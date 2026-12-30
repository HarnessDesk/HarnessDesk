import { expect, test, type Locator } from '@playwright/test'

// A long pasted task in the message box. Whatever of it shows, shows as whole
// lines: none cut at the top edge, none half under the buttons, also after the
// column narrows because a panel opened beside it.

const task = Array.from({ length: 24 }, (_, at) => `${at + 1}. Keep the good presets and set a damaged one aside under a dated name beside it.`).join('\n')

/** Pixels of a line showing at the top and bottom edges of the box, past a whole line. 0 and 0 when nothing is cut. */
const cut = (field: Locator) => field.evaluate((box: HTMLTextAreaElement) => {
  const style = getComputedStyle(box)
  const line = parseFloat(style.lineHeight), before = parseFloat(style.paddingTop), after = parseFloat(style.paddingBottom)
  const end = box.scrollHeight - after
  const part = (edge: number) => edge <= before || edge >= end ? 0 : Math.min((edge - before) % line, line - (edge - before) % line)
  return { top: Math.round(part(box.scrollTop)), bottom: Math.round(part(box.scrollTop + box.clientHeight)) }
})

/** How far the text's end is below what shows. */
const hidden = (field: Locator) => field.evaluate((box) => Math.round(box.scrollHeight - box.clientHeight - box.scrollTop))

test('a long pasted task shows whole lines, also once the column narrows', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 })
  await page.goto('/preview.html?frames=conversation-composer')
  const field = page.locator('[data-frame-id="conversation-composer"] textarea[data-slot="composer-text"]')
  await field.fill(task)
  await field.evaluate((box) => { box.scrollTop = box.scrollHeight })
  await expect.poll(() => cut(field)).toEqual({ top: 0, bottom: 0 })
  await expect.poll(() => hidden(field)).toBe(0)

  // The panel at the right opens: the column loses width with the caret still at the end.
  await page.setViewportSize({ width: 620, height: 900 })
  await expect.poll(() => hidden(field)).toBe(0)
  await expect.poll(() => cut(field)).toEqual({ top: 0, bottom: 0 })

  // Scrolled part of a line by hand, it comes to rest on a line.
  await field.hover()
  await page.mouse.wheel(0, -50)
  await expect.poll(() => cut(field)).toEqual({ top: 0, bottom: 0 })
})
