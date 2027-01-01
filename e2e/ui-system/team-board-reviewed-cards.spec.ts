import { expect, test, type Locator, type Page } from '@playwright/test'

/*
 * What a finished card says of its review, and the page's line, as drawn: every
 * sentence arrives whole, nothing runs out of its card, and Needs you holds only
 * what waits for the person. Frames are written when HD_REVIEWED_FRAMES names a
 * folder.
 */

const APPROVED = 'Approved by Code reviewer'
const SAYS: Readonly<Record<number, string>> = {
  1: 'Approved by Code reviewer and Security reviewer',
  2: 'Waiting for review by Code reviewer',
  3: 'Code reviewer asked for changes',
  4: 'Code reviewer asked for changes · nobody on it',
  5: `${APPROVED} · changed since`,
  6: `${APPROVED} · uncommitted changes not reviewed`,
  7: `Fixed in #8 · ${APPROVED} · commits before the fix not reviewed`,
  8: `${APPROVED} · commits before the fix not reviewed`,
  9: `${APPROVED} · uncommitted changes could not be read`,
  10: `${APPROVED} · branch unknown`,
  11: 'Code reviewer asked for changes · fix set aside',
  14: 'Nothing checked',
  15: `${APPROVED} · earlier commits on this card not reviewed`,
}
/** Sent back with nobody on it, moved on, not all read, or never looked at. */
const WAITS_FOR_THE_PERSON = [4, 5, 6, 8, 9, 10, 14, 15]
const PAGE_LINE = '1 card sent back, nobody on it · 6 cards not fully reviewed · 1 card finished without a check'
const NARROW = 480

const open = async (page: Page, theme: 'light' | 'dark', width: number, query = '') => {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(`/preview.html?reviewed-board&theme=${theme}${query}`)
  await page.evaluate(() => document.fonts.ready)
}

/** A frame from the top: finding each card in turn leaves the panes scrolled part way. */
const frame = async (page: Page, name: string) => {
  if (!process.env.HD_REVIEWED_FRAMES) return
  await page.evaluate(() => { for (const node of document.querySelectorAll('*')) if (node.scrollTop) node.scrollTop = 0 })
  await page.screenshot({ path: `${process.env.HD_REVIEWED_FRAMES}/${name}.png` })
}

/**
 * How `text` is drawn inside `owner`: whether any of it is cut by a box that
 * clips or an ellipsis, leaves the owner, or is set under the reading size.
 */
const drawn = async (line: Locator, owner: Locator) => owner.evaluate((box, node) => {
  const bounds = box.getBoundingClientRect()
  const faults: string[] = []
  const range = document.createRange()
  const walk = document.createTreeWalker(node as Node, NodeFilter.SHOW_TEXT)
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    if (!text.textContent?.trim()) continue
    range.selectNodeContents(text)
    for (const rect of range.getClientRects()) {
      if (rect.width === 0) continue
      if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.bottom > bounds.bottom + 1) faults.push(`outside: ${text.textContent}`)
      // Every ancestor that clips must hold the whole of the line's box.
      for (let at: Element | null = text.parentElement; at; at = at.parentElement) {
        const style = getComputedStyle(at)
        if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
        const clip = at.getBoundingClientRect()
        // A scrolling pane reaches what is below it; only its sides cut a line.
        const scrolls = /auto|scroll/.test(style.overflowY)
        if (rect.left < clip.left - 1 || rect.right > clip.right + 1 || (!scrolls && (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1))) {
          faults.push(`clipped by ${at.getAttribute('data-slot') ?? at.tagName}: ${text.textContent}`)
        }
      }
    }
    if (parseFloat(getComputedStyle(text.parentElement!).fontSize) < 12) faults.push(`small: ${text.textContent}`)
  }
  return [...new Set(faults)]
}, await line.elementHandle())

/** Words that leave their card, wherever they are on it. */
const overflowing = (card: Locator) => card.evaluate((box) => {
  const bounds = box.getBoundingClientRect()
  return [...box.querySelectorAll('*')].flatMap((node) => {
    const rect = node.getBoundingClientRect()
    return rect.width > 1 && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1) ? [node.textContent ?? node.tagName] : []
  })
})

for (const theme of ['light', 'dark'] as const) {
  test(`reviewed cards say it whole on the Board at 1280 in ${theme}`, async ({ page }) => {
    await open(page, theme, 1280)
    const board = page.locator('[data-slot="board"]')
    for (const [id, words] of Object.entries(SAYS)) {
      const card = board.locator(`[data-slot="board-card"][data-task-target="${id}"]`)
      await card.scrollIntoViewIfNeeded()
      const line = card.getByText(words, { exact: true })
      await expect(line, `#${id}`).toBeVisible()
      expect(await drawn(line, card), `#${id}`).toEqual([])
      expect(await overflowing(card), `#${id}`).toEqual([])
    }
    const waiting = await board.locator('[data-column="needs"] [data-slot="board-card"]').evaluateAll((cards) => cards.map((card) => Number(card.getAttribute('data-task-target'))))
    expect(waiting.sort((a, b) => a - b)).toEqual(WAITS_FOR_THE_PERSON)
    await board.evaluate((el) => { el.scrollLeft = 0 })
    await frame(page, `board-1280-${theme}`)
    await board.evaluate((el) => { el.scrollLeft = el.scrollWidth })
    await frame(page, `board-1280-${theme}-end`)
  })

  test(`reviewed cards say it whole in the list at ${NARROW} in ${theme}`, async ({ page }) => {
    await open(page, theme, NARROW)
    const list = page.locator('[data-slot="board-list"]')
    for (const [id, words] of Object.entries(SAYS)) {
      const row = list.locator(`tr[data-job="${id}"]`)
      await row.scrollIntoViewIfNeeded()
      const line = row.getByText(words, { exact: true })
      await expect(line, `#${id}`).toBeVisible()
      expect(await drawn(line, row), `#${id}`).toEqual([])
    }
    const waiting = await list.locator('tbody tr').evaluateAll((rows) => {
      let group: string | null = null
      return rows.flatMap((row) => {
        group = row.getAttribute('data-state-group') ?? group
        return group === 'needs' && row.hasAttribute('data-job') ? [Number(row.getAttribute('data-job'))] : []
      })
    })
    expect(waiting.sort((a, b) => a - b)).toEqual(WAITS_FOR_THE_PERSON)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    await frame(page, `list-${NARROW}-${theme}`)
  })

  for (const width of [1280, NARROW]) test(`the page's line about reviews is whole at ${width} in ${theme}`, async ({ page }) => {
    for (const [query, words, name] of [
      ['&page', PAGE_LINE, 'page'],
      ['&page&approved', '2 cards approved by Code reviewer and Security reviewer', 'page-approved'],
    ] as const) {
      await open(page, theme, width, query)
      const overview = page.locator('[data-slot="team-overview"]')
      const line = overview.getByText(words, { exact: true })
      await line.scrollIntoViewIfNeeded()
      await expect(line).toBeVisible()
      expect(await drawn(line, overview), name).toEqual([])
      await frame(page, `${name}-${width}-${theme}`)
    }
  })
}
