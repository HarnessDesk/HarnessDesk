import { expect, test, type Page } from '@playwright/test'
import path from 'node:path'
import { COLLECT, textReasons } from '../../script/shots/audit.mjs'
import { teamSeats } from './team-frame-actions'

const frame = async (page: Page, name: string) => {
  await page.evaluate(() => document.fonts.ready)
  expect(textReasons(await page.evaluate(COLLECT))).toEqual([])
  if (process.env.SWEEP_FRAMES_DIR) await page.screenshot({ path: path.join(process.env.SWEEP_FRAMES_DIR, `${name}.png`) })
}

for (const theme of ['light', 'dark'] as const) {
  test(`Board columns keep names and cards level when a foundation moves the target in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?board-list&theme=${theme}`)
    const board = page.locator('[data-frame-id="board-list-page"] [data-slot="board"]')
    expect(await board.locator('[data-slot="board-column"][data-bare]').evaluateAll(columns =>
      columns.map(column => column.getAttribute('data-column')))).toEqual(['working', 'review'])
    for (const target of [24, 28, 32]) {
      await page.evaluate(target => document.body.style.setProperty('--hd-icon-target', `${target}px`), target)
      const tops = await board.evaluate(node => ({
        names: [...node.querySelectorAll('[data-slot="board-column"] h3')].map(name => name.getBoundingClientRect().top),
        cards: [...node.querySelectorAll('[data-slot="board-column"]:not([data-bare])')].map(column => column.querySelector('[data-slot="board-card"]')!.getBoundingClientRect().top),
      }))
      if (target === 32) await frame(page, `board-${theme}`)
      expect.soft(tops.names).toHaveLength(5)
      expect.soft(new Set(tops.names).size).toBe(1)
      expect.soft(tops.cards).toHaveLength(3)
      expect.soft(new Set(tops.cards).size).toBe(1)
    }
  })

  test(`Team seat actions keep their full keyboard ring inside clipping ancestors in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?team-frame=running&theme=${theme}`)
    const team = page.locator('[data-frame-id="team-frame"]')
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const seats = await teamSeats(team)
      const trigger = seats.getByRole('button', { name: /^Actions for / }).first()
      await expect(trigger).toBeVisible()
      await trigger.focus()
      await page.keyboard.press('Tab')
      await trigger.focus()
      await expect(trigger).toBeFocused()
      const clipped = await trigger.evaluate(node => {
        const style = getComputedStyle(node)
        const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
        const rect = node.getBoundingClientRect()
        const hits: string[] = []
        for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const css = getComputedStyle(ancestor)
          const box = ancestor.getBoundingClientRect()
          const margin = css.overflowX === 'clip' && css.overflowY === 'clip' ? parseFloat(css.overflowClipMargin.split(' ').at(-1) ?? '') || 0 : 0
          if (/(hidden|clip|auto|scroll)/.test(css.overflowX) && (rect.left - reach < box.left - margin - 0.5 || rect.right + reach > box.right + margin + 0.5)) hits.push('inline')
          if (/(hidden|clip|auto|scroll)/.test(css.overflowY) && (rect.top - reach < box.top - margin - 0.5 || rect.bottom + reach > box.bottom + margin + 0.5)) hits.push('block')
        }
        return { reach, hits }
      })
      await frame(page, `members-${width}-${theme}`)
      expect(clipped.reach).toBeGreaterThan(0)
      expect.soft(clipped.hits).toEqual([])
    }
  })

  for (const surface of ['timeline', 'inspector'] as const) for (const focused of ['opener', 'confirm'] as const) {
    test(`${surface} consent moves focus from ${focused} to Keep when its Run ends in ${theme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme })
      await page.goto(`/preview.html?theme=${theme}`)
      await page.evaluate(async surface => {
        const root = document.getElementById('root')!
        root.remove()
        const container = document.createElement('section')
        document.body.appendChild(container)
        // Vite loads the fixture from this checkout, using the production dialog.
        const url = '/src/preview/frames-retry-lifecycle.tsx'
        const { mountRetryLifecycle } = await import(url)
        mountRetryLifecycle(container, surface)
      }, surface)
      const opener = page.getByRole('button', { name: 'Run again…', exact: true, includeHidden: true })
      await opener.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('alertdialog', { name: 'Run this check again?' })
      await expect(dialog.getByRole('button', { name: 'Run again', exact: true })).toBeEnabled()
      if (focused === 'confirm') await dialog.getByRole('button', { name: 'Run again', exact: true }).focus()
      else await expect(dialog).toBeFocused()
      // The lifecycle update comes from outside the modal, as the host's event does.
      await page.getByRole('button', { name: 'End Run', exact: true, includeHidden: true }).evaluate((node: HTMLButtonElement) => node.click())
      if (focused === 'opener') await frame(page, `consent-${surface}-${theme}`)
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('This run is settled. Start a new run to run this check again.')
      await expect(dialog.getByRole('button', { name: 'Run again', exact: true })).toBeDisabled()
      await expect(dialog.getByRole('button', { name: 'Keep', exact: true })).toBeFocused()
      if (focused === 'opener') await page.keyboard.press('Escape')
      else await page.keyboard.press('Enter')
      await expect(dialog).toBeHidden()
    })
  }
}
