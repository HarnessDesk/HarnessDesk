import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

test('an ended shell hides the cursor and a new shell draws it again', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-terminal-ended=1', 'light', 1280)
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.locator('[data-work-tool="terminal"]:visible').click()
  const pane = page.locator('[data-frame-region="right"]')
  await expect(pane.getByText('This terminal has ended.')).toBeVisible()
  const terminal = pane.locator('.xterm:visible')
  const cursor = terminal.locator('.xterm-cursor')
  await terminal.locator('.xterm-helper-textarea').focus()
  await expect(cursor).toHaveCount(0)
  await page.keyboard.press('Tab')
  const restart = pane.locator('[data-terminal-restart]')
  await expect(restart).toHaveAccessibleName('New shell')
  await expect(restart).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(pane.getByText('This terminal has ended.')).toBeHidden()
  await expect(terminal.locator('.xterm-helper-textarea')).toBeFocused()
  await expect(cursor).toHaveCount(1)
})

/**
 * The terminal's bottom edge carries nothing off the theme's background
 * (#1169). xterm lays out whole rows, so a dock height that is not a multiple
 * of the row height leaves a strip under the last row; xterm 6's stylesheet
 * painted that strip black, a bar under the prompt in either theme. Measured,
 * not looked at: every point of the strip, at several heights, must land on
 * paint the colour of the theme's background.
 */
for (const scheme of ['light', 'dark'] as const) {
  test(`the terminal's bottom edge is the theme's background in ${scheme}, at any dock height`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('/preview.html')
    const terminal = page.locator('.xterm').first()
    await terminal.waitFor()
    await terminal.scrollIntoViewIfNeeded()

    const strips: number[] = []
    for (const height of [201, 263, 300, 317]) {
      const before = await terminal.evaluate((xterm) => xterm.querySelector('.xterm-scrollable-element')!.getBoundingClientRect().height)
      // Resize the dock, including its header, as the workbench does. Growing
      // only xterm's host leaves the pane at 320px and clips the strip we mean
      // to measure (#1252). Whether a strip lands there depends on the font's
      // platform-specific row height; 317px also exposed this on macOS.
      await terminal.evaluate((xterm, px) => {
        const pane = xterm.closest('[data-slot="tool-pane"]')!
        pane.parentElement!.style.height = `${px}px`
      }, height)
      // Wait for xterm's own refit: its rows have moved off the last height, fit inside the new one, and leave less
      // than one row over. Each step changes the height by more than a row, so stale geometry cannot pass.
      await expect.poll(() => terminal.evaluate((xterm, previous) => {
        const rows = xterm.querySelector('.xterm-scrollable-element')!.getBoundingClientRect()
        const count = xterm.querySelectorAll('.xterm-rows > div').length
        const row = count > 0 ? rows.height / count : Infinity
        const box = xterm.getBoundingClientRect()
        return rows.height !== previous && rows.height <= box.height && box.height - rows.height < row
      }, before)).toBe(true)
      const found = await terminal.evaluate((xterm) => {
        const themed = xterm.querySelector('.xterm-scrollable-element')!
        const expected = getComputedStyle(themed).backgroundColor
        const box = xterm.getBoundingClientRect()
        const rows = themed.getBoundingClientRect()
        const paintAt = (x: number, y: number): string => {
          for (const element of document.elementsFromPoint(x, y)) {
            const colour = getComputedStyle(element).backgroundColor
            if (colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') return colour
          }
          return 'none'
        }
        const off: string[] = []
        // The strip between the last row and the pane's bottom, clear of the vertical scrollbar on the right.
        for (let y = Math.ceil(rows.bottom); y < Math.floor(box.bottom); y += 1) {
          for (let x = box.left + 2; x < box.right - 16; x += 40) {
            // A clipped or offscreen terminal would sample another surface.
            if (!document.elementsFromPoint(x, y).includes(xterm)) off.push(`${Math.round(x)},${y}: outside terminal`)
            const colour = paintAt(x, y)
            if (colour !== expected) off.push(`${Math.round(x)},${y}: ${colour}`)
          }
        }
        return { expected, strip: Math.floor(box.bottom) - Math.ceil(rows.bottom), off: off.slice(0, 5) }
      })
      expect(found.off, `at ${height}px the ${found.strip}px strip under the last row is not ${found.expected}`).toEqual([])
      strips.push(found.strip)
    }
    // An empty strip at every height would measure nothing: at least one height must leave one to check.
    expect(Math.max(...strips), `no dock height left a strip to measure: ${strips.join(', ')}`).toBeGreaterThan(0)

    // A palette switch with the terminal open: xterm's rows and the viewport under them move together.
    await page.evaluate(() => document.body.setAttribute('data-hd-palette', 'editorial'))
    await expect.poll(() => terminal.evaluate((xterm) => {
      const rows = getComputedStyle(xterm.querySelector('.xterm-scrollable-element')!).backgroundColor
      const viewport = getComputedStyle(xterm.querySelector('.xterm-viewport')!).backgroundColor
      const surface = getComputedStyle(document.body).getPropertyValue('--hd-surface-fill').trim()
      return { same: rows === viewport, moved: surface !== '' }
    })).toEqual({ same: true, moved: true })
  })
}

for (const [width, theme] of [[900, 'light'], [640, 'dark']] as const) {
  test(`Command-J from a full-width terminal puts typing in Chat at ${width}px`, async ({ page }) => {
    await openFrame(page, 'frame-wall=conversation&frame-terminal=1', theme, width)
    const shell = page.locator('.xterm-helper-textarea:visible')
    await expect(shell).toBeFocused()
    const composer = page.locator('[data-frame-region="main"] [data-slot="composer-text"]')
    await expect(composer).toBeHidden()
    await page.keyboard.press('Control+j')
    await expect(shell).toBeFocused()
    await page.keyboard.press('Meta+j')
    await expect(composer).toBeFocused()
    await page.keyboard.type('Check this conversation')
    await expect(composer).toHaveValue('Check this conversation')
  })
}

test('Command-J keeps a docked terminal beside Chat while focusing the message box', async ({ page }) => {
  await openFrame(page, 'frame-wall=conversation&frame-terminal=1', 'light', 1280)
  const shell = page.locator('.xterm-helper-textarea:visible')
  await expect(shell).toBeFocused()
  await page.keyboard.press('Meta+j')
  await expect(page.locator('[data-frame-region="main"] [data-slot="composer-text"]')).toBeFocused()
  await expect(shell).toBeVisible()
})
