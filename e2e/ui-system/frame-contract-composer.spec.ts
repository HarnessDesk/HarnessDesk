import { openWallDestination } from './frame-wall-actions'
import { expect, test } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { WALL_THEMES } from './frame-wall-destinations'
import { openFrame, expectMenuGeometry } from './frame-contract-helpers'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })


// The independent Composer subset of C2; More/Undo follows B after the merge.
for (const theme of WALL_THEMES) for (const width of [1440, 1100, 720]) {
  test(`C2 Composer Add at ${width} in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation', theme, width)
    await page.getByRole('button', { name: 'Add', exact: true }).first().click()
    const surface = page.locator('[data-popup-kind="menu"]:visible').last()
    await expect(surface).toBeVisible()
    await expectMenuGeometry(surface)
    const rows = surface.locator('[data-menu-row]')
    expect(await rows.count()).toBeGreaterThanOrEqual(4)
    await expect(surface.getByRole('menuitem', { name: 'Add a file @', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Add', exact: true }).first()).toBeFocused()
  })
}
for (const theme of WALL_THEMES) for (const width of [1440, 1100, 720]) {
  test(`C2 Undo is outside More at ${width} in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-conversation-actions=1', theme, width)
    await openWallDestination(page, { undo: true })
    await expect(page.getByRole('alertdialog', { name: 'Undo the last turn?' })).toBeVisible()
    await expect(page.locator('[data-popup-kind="menu"]:visible')).toHaveCount(0)
    await page.getByRole('button', { name: 'Keep', exact: true }).click()
    await expect(page.getByRole('alertdialog')).toBeHidden()
  })
}

// Composer fit follow-up: real toolbar values, including the 720px folded state.
for (const theme of WALL_THEMES) {
  test(`Composer fit: permission value and trailing chevron stay together at 1280 in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft&frame-composer-values=1', theme, 1280)
    expect((await page.locator('[data-frame-region="left"]').boundingBox())!.width).toBeGreaterThan(0)
    // Full-value fitting uses the sidebar's remaining main, with D1's independent rail put away.
    const rail = page.getByRole('button', { name: 'Toggle rail', exact: true })
    if (await rail.getAttribute('aria-expanded') === 'true') await rail.click()
    await expect.poll(async () => (await page.locator('[data-frame-region="main"]').boundingBox())!.width).toBe(1280 - FRAME.sidebar.width)
    const tools = page.locator('[data-slot="composer-tools"]:visible').last()
    const permission = tools.locator('[data-composer-track="permissions"] button')
    const label = permission.locator('[data-slot="text"][data-role="row"]')
    await expect(label).toHaveText('Workspace write')
    const geometry = await permission.evaluate(button => {
      const text = button.querySelector<HTMLElement>('[data-slot="text"][data-role="row"]')!
      const range = document.createRange(); range.selectNodeContents(text)
      const ink = range.getBoundingClientRect()
      const chevron = [...button.querySelectorAll<SVGElement>('svg')].at(-1)!.getBoundingClientRect()
      return { width: text.clientWidth, scroll: text.scrollWidth, chevronGap: chevron.left - ink.right }
    })
    expect(geometry.scroll, 'the full permission value should fit').toBeLessThanOrEqual(geometry.width)
    expect(geometry.chevronGap, 'the chevron should follow the value at the trigger gap').toBeLessThanOrEqual(5)
    const model = tools.locator('[data-composer-track="model"] button')
    await expect(model).toHaveAccessibleName('GPT-6.2-Sol medium')
  })

  test(`Composer fit: Mode and Permissions keep their marks at main 560 in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-composer-values=1', theme, 1280)
    expect((await page.locator('[data-frame-region="left"]').boundingBox())!.width).toBeGreaterThan(0)
    const top = page.locator('[data-slot="top-bar"]:visible')
    const rail = top.getByRole('button', { name: 'Toggle rail', exact: true })
    if (await rail.getAttribute('aria-expanded') === 'true') await rail.click()
    await top.getByRole('button', { name: 'Changes', exact: true }).click()
    const main = page.locator('[data-frame-region="main"]:visible')
    const right = page.locator('[data-frame-region="right"]:visible')
    await expect(right).toBeVisible()
    await expect.poll(async () => Math.round((await right.boundingBox())!.width)).toBe(FRAME.rightPanel.width)
    const before = (await main.boundingBox())!
    const seam = page.getByRole('separator', { name: 'Resize the right panel', exact: true })
    const seamBox = (await seam.boundingBox())!
    const y = seamBox.y + seamBox.height / 2
    const x = seamBox.x + seamBox.width / 2
    const delta = before.width - 560
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - delta, y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => Math.round((await main.boundingBox())!.width)).toBe(560)
    await expect(page.locator('[data-frame-region="right"]')).toBeVisible()
    const tools = page.locator('[data-slot="composer-tools"]:visible').last()
    // Overflow folds in stages (docs/decisions.md, "A running conversation's
    // agent chip keeps its name"): in a conversation Mode, More, context and
    // Permissions give up their words first; the agent's name may go only after
    // Permissions is down to its shield, as it does here for "Code reviewer".
    // A folded chip keeps its mark and its whole value for assistive
    // technology — never a clipped word or a lone initial.
    const modeTrack = tools.locator('[data-composer-track="mode"]')
    const modeChip = modeTrack.locator('[data-slot="chip"]')
    await expect(modeTrack).toHaveAttribute('data-folded')
    expect(await modeChip.locator('svg').count(), 'a folded Mode keeps its mark').toBeGreaterThan(0)
    await expect(modeChip.locator('[data-slot="chip-words"] > span:not(.sr-only)')).toHaveCount(0)
    await expect(modeChip.locator('.sr-only')).toHaveText('Default')
    const markOverflow = await modeChip.evaluate(node => {
      const track = node.closest('[data-composer-track]')!.getBoundingClientRect()
      const chip = node.getBoundingClientRect()
      return Math.max(track.left - chip.left, chip.right - track.right)
    })
    expect(markOverflow, 'the Mode mark should stay inside its track').toBeLessThanOrEqual(1)
    const permission = tools.locator('[data-composer-track="permissions"]')
    await expect(permission).toHaveAttribute('data-folded')
    expect(await permission.locator('svg').count(), 'a folded Permissions keeps its shield').toBeGreaterThan(0)
    const permissionOverflow = await permission.locator('button').first().evaluate(node => {
      const track = node.closest('[data-composer-track]')!.getBoundingClientRect()
      const chip = node.getBoundingClientRect()
      return Math.max(track.left - chip.left, chip.right - track.right)
    })
    expect(permissionOverflow, 'the folded Permissions should stay inside its track').toBeLessThanOrEqual(1)
    await expect(tools.locator('[data-composer-track="model"]')).not.toHaveAttribute('data-folded')
    const usage = tools.locator('[data-composer-track="context"] button')
    await expect(usage).toHaveAccessibleName('Usage')
    await expect(usage).toHaveAttribute('title', 'Usage')
    await expect(usage.locator('[data-role="meta"]')).toHaveCount(0)
    const model = tools.locator('[data-composer-track="model"] button')
    await expect(model).toHaveAccessibleName(/GPT-6\.2-Sol.*medium/)
  })

  {

    for (const [item0, width] of ([1280, 720]).entries()) test(`Composer fit: Usage carries its name without repeating the word in ${theme} [item ${[item0].join('-')}]`, async ({ page }) => {

      await openFrame(page, 'frame-wall=draft&frame-composer-values=1', theme, width)
      const tools = page.locator('[data-slot="composer-tools"]:visible').last()
      const usage = tools.locator('[data-composer-track="context"] button')
      await expect(usage).toHaveAccessibleName('Usage')
      await expect(usage).toHaveAttribute('title', 'Usage')
      const folded = await tools.locator('[data-composer-track="context"]').getAttribute('data-folded')
      if (folded === null) await expect(usage.locator('[data-slot="progress-ring"]')).toBeVisible()
      else {
        await expect(usage.locator('[data-slot="progress-ring"]')).toHaveCount(0)
        await expect(usage.locator('svg')).toBeVisible()
      }
      await expect(usage.locator('[data-role="meta"]')).toHaveCount(0)
      const overflow = await usage.evaluate(button => button.getBoundingClientRect().right - button.closest('[data-composer-track]')!.getBoundingClientRect().right)
      expect(overflow, `the usage button should fit its track at ${width}px`).toBeLessThanOrEqual(1)


    })
  }

  test(`Composer fit: folded Mode never shows a lone initial at 720 in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=draft&frame-composer-values=1', theme, 720)
    expect((await page.locator('[data-frame-region="left"]').boundingBox())!.width).toBeGreaterThan(0)
    const modeTrack = page.locator('[data-slot="composer-tools"]:visible [data-composer-track="mode"]')
    const chip = modeTrack.locator('[data-slot="chip"]')
    if (await chip.count()) {
      const folded = await modeTrack.getAttribute('data-folded') !== null || await modeTrack.getAttribute('data-tight') !== null
      if (folded) {
        expect(await chip.locator('svg').count(), 'a folded fact keeps its mode mark').toBeGreaterThan(0)
        await expect(chip.locator('[data-slot="chip-words"] > span:not(.sr-only)')).toHaveCount(0)
      } else {
        const modeWords = chip.locator('[data-slot="chip-words"] > span:not(.sr-only)')
        const geometry = await modeWords.evaluate(node => ({ text: node.textContent?.trim(), width: node.clientWidth, scroll: node.scrollWidth }))
        expect(geometry.text).toBe('Default')
        expect(geometry.scroll).toBeLessThanOrEqual(geometry.width)
      }
    }
  })
}

// A message typed while sub-agents outlast the turn: Send and Stop are two
// coins side by side in the corner, Stop outboard, neither drawn over the other.
for (const theme of WALL_THEMES) {
  test(`Send and Stop sit side by side while sub-agents work in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?idle-stop&theme=${theme}`)
    await page.evaluate(async () => { await document.fonts.ready })
    const frame = page.locator('[data-frame-id="idle-stop-typed"]')
    const send = frame.getByRole('button', { name: 'Send', exact: true })
    const stop = frame.getByRole('button', { name: 'Stop', exact: true })
    await expect(send).toBeVisible()
    await expect(stop).toBeVisible()
    const corner = frame.locator('[data-composer-track="send"]')
    const [a, b, track] = [await send.boundingBox(), await stop.boundingBox(), await corner.boundingBox()]
    expect(a && b && track).toBeTruthy()
    expect(a!.x + a!.width, 'Stop starts after Send ends').toBeLessThanOrEqual(b!.x)
    // The corner fits what it draws: Send later may sit inboard of Send, but no empty room does.
    const first = await corner.evaluate((node) => Math.min(...[...node.querySelectorAll<HTMLElement>('button')]
      .filter((button) => button.offsetParent).map((button) => button.getBoundingClientRect().left)))
    expect(first, 'the corner starts at its first control').toBeCloseTo(track!.x, 0)
    expect(a!.x, 'Send lies inside the corner').toBeGreaterThanOrEqual(track!.x - 0.5)
    expect(b!.x + b!.width, 'the corner ends at Stop').toBeCloseTo(track!.x + track!.width, 0)
    // Each coin is drawn whole and can be reached at its center.
    const drawn = await corner.evaluate((node) => [...node.querySelectorAll<HTMLElement>('[data-slot="composer-send"]')].map((coin) => {
      const box = coin.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return hit === coin || coin.contains(hit)
    }))
    expect(drawn).toEqual([true, true])
  })
}
