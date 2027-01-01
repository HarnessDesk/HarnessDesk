import { expect, type Locator, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'

/**
 * One row says where you are: the window's bar holds the page's name, its
 * views, what narrows it and its act, then the window's tools. A bar too
 * narrow for all of it gives parts back in a fixed order, so a check asks for
 * a control here instead of naming the place it stands at one width.
 */

/** Where a page's search, choices and act stand: in the bar, or in the page's first row once the bar gave them back. */
export const PAGE_CONTROLS = '[data-topbar="acts"]:visible, [data-slot="page-options"]:visible'
/** The one low row over a Team's view: Findings, then the view's menu. */
export const VIEW_ROW = '[data-slot="work-view-row"]:visible'

export const settleFrameBar = async (bar: Locator): Promise<void> => {
  // The title keeps its floor during measurement too. Wait for the staged
  // fold to settle before choosing between a part's two places.
  await bar.evaluate(async node => {
    await document.fonts.ready
    let previous = ''
    let stable = 0
    while (stable < 4) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const given = [...node.querySelectorAll<HTMLElement>('[data-bar-fields], [data-bar-act], [data-bar-views]')].map(part => part.hidden)
      const current = `${node.getAttribute('data-fold')}:${given}:${node.getBoundingClientRect().width}`
      stable = current === previous ? stable + 1 : 0
      previous = current
    }
  })
}

const barOf = (scope: Locator): Locator => scope.locator('[data-slot="top-bar"]:visible').first()

/** Go to one of the page's views: its tab, or its row in the one button a narrow bar draws for all of them. */
export const selectBarView = async (scope: Locator, value: string): Promise<void> => {
  const bar = barOf(scope), tab = bar.locator(`[data-bar-tab="${value}"]`)
  await expect(tab).toHaveCount(1)
  await settleFrameBar(bar)
  if (await tab.isVisible()) await tab.click()
  else {
    const label = await tab.evaluate(node => [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.textContent).join('').trim())
    await bar.locator('[data-bar-view]').getByRole('button').click()
    await scope.page().getByRole('menuitemradio').filter({ has: scope.page().getByText(label, { exact: true }) }).click()
    await expect(scope.page().getByRole('menu')).toHaveCount(0)
  }
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/** What the view shows is chosen beside it, in the bar when the view has no act, or in More once the bar is too narrow. */
export const openViewMenu = async (page: Page): Promise<void> => {
  const bar = barOf(page.locator('body'))
  await settleFrameBar(bar)
  const menu = page.locator(`${PAGE_CONTROLS}, ${VIEW_ROW}`)
    .getByRole('button', { name: /^(View|Together|Split|Board|List|All|Open|Blocking|Running)$/ })
  if (await menu.count()) await menu.click()
  else await bar.getByRole('button', { name: 'More', exact: true }).click()
}

/** Press one of the window's tools: its door in the bar, or its row in More once a pane beside the bar has made it narrow. */
export const pressTool = async (page: Page, name: string): Promise<void> => {
  const bar = barOf(page.locator('body')), door = bar.getByRole('button', { name, exact: true })
  await settleFrameBar(bar)
  if (await door.count()) await door.click()
  else {
    await bar.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click()
    await expect(page.getByRole('menu')).toHaveCount(0)
  }
}

/**
 * Where a page's one h1 stands. A page whose column is centred (`Page width`
 * settings or reading) names itself in the page, on the sidebar wordmark's
 * line; every wide page is named by the bar, and so is every page once the bar
 * is too narrow for a second head under it.
 */
export const namesItself = (measure: string | null, barWidth: number): boolean =>
  (measure === 'settings' || measure === 'reading') && barWidth >= FRAME.bar.narrow

/** The page's name, wherever it stands. `expectOneRowHead` holds it to its place. */
export const pageName = (scope: Page | Locator): Locator =>
  scope.locator('[data-slot="top-bar"] [data-topbar="name"] h1, [data-page-destination] [data-page-head][data-own] h1').filter({ visible: true })
/** The name of a centred page, in the page's own head. */
export const ownPageName = (scope: Page | Locator): Locator =>
  scope.locator('[data-page-destination]:not([hidden]) [data-slot="page"] > [data-page-head][data-own] h1').filter({ visible: true })

export interface OneRowHead {
  /** The page is due a head of its own, by its width and the bar's. */
  readonly own: boolean
  /** The row in the page, when it is drawn: the page's first, one bar tall. */
  readonly row: { readonly top: number; readonly bottom: number; readonly height: number; readonly first: boolean } | null
  readonly wordmark: number | null
  readonly bar: { readonly top: number; readonly bottom: number; readonly height: number; readonly overflow: number }
  readonly names: readonly { readonly text: string; readonly inBar: boolean; readonly role: string | null }[]
  /** The name's first letter, and the end of the sidebar's controls when they stand in front of it. */
  readonly name: { readonly left: number; readonly middle: number } | null
  readonly lead: number | null
  readonly act: { readonly right: number; readonly middle: number; readonly inBar: boolean } | null
  /** Where the window's tools start, if there are any. */
  readonly tools: number | null
  readonly content: { readonly left: number; readonly right: number }
  /** What the page starts with, under any head of its own. A section starts at its label, also when a wrapper holds it. */
  readonly first: { readonly top: number; readonly left: number; readonly section: boolean } | null
  readonly documentOverflow: number
}

/** The bar and the page under it, read at once. `column` is the page's own column (`[data-slot="page"]`). */
export const readOneRowHead = async (column: Locator): Promise<OneRowHead> => {
  const { measure, ...head } = await column.evaluate(node => {
  const drawn = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden'
  const scope = node.closest('[data-slot="fixed-shell"]') ?? document
  const row = [...scope.querySelectorAll('[data-slot="top-bar"]')].find(drawn)!, bar = row.parentElement!
  const box = bar.getBoundingClientRect()
  const all = (selector: string) => [...row.querySelectorAll(selector)].filter(drawn)
  // The words themselves: a title that opens a menu is a button whose padding reaches past them.
  const own = [...node.children].find(child => child.matches('[data-page-head][data-own]') && drawn(child)) ?? null
  const words = (own?.querySelector('h1') ?? all('[data-topbar="name"] h1, [data-topbar-title] [data-slot="text"]')[0])?.getBoundingClientRect()
  const lead = all('[data-topbar="lead"] button').at(-1), tools = all('[data-topbar="tools"] button')[0]
  const verb = [...own?.querySelectorAll('[data-bar-act]') ?? []].filter(drawn)[0] ?? all('[data-bar-act]')[0], act = verb?.getBoundingClientRect()
  const wordmark = [...scope.querySelectorAll('[data-left-brand] [data-role="wordmark"]')].find(drawn)?.getBoundingClientRect()
  let frame: Element = node
  const measured = node.querySelector(':scope > [data-page-measure]')
  if (measured) frame = measured
  const css = getComputedStyle(frame), outer = frame.getBoundingClientRect()
  const block = [...frame.children].find(child => child !== own && drawn(child) && child.getBoundingClientRect().height > 0)
  const label = block?.matches('[data-section-head]') ? block : block?.firstElementChild?.matches('[data-section-head]') ? block.firstElementChild : null
  const start = block?.matches('[data-slot="section"]') ? block : label ?? block, first = start?.getBoundingClientRect()
  const row1 = own?.getBoundingClientRect()
  return {
    measure: node.getAttribute('data-measure') ?? node.getAttribute('data-width'),
    width: box.width,
    row: own && row1 ? { top: row1.top, bottom: row1.bottom, height: row1.height, first: node.firstElementChild === own } : null,
    wordmark: wordmark ? wordmark.top + wordmark.height / 2 : null,
    bar: { top: box.top, bottom: box.bottom, height: box.height, overflow: bar.scrollWidth - bar.clientWidth },
    names: [...scope.querySelectorAll('h1')].filter(drawn).map(name => ({ text: name.textContent ?? '', inBar: row.contains(name), role: name.getAttribute('data-role') })),
    name: words ? { left: words.left, middle: words.top + words.height / 2 } : null,
    lead: lead ? lead.getBoundingClientRect().right : null,
    act: act ? { right: act.right, middle: act.top + act.height / 2, inBar: row.contains(verb!) } : null,
    tools: tools ? tools.getBoundingClientRect().left : null,
    content: { left: outer.left + parseFloat(css.paddingLeft), right: outer.right - parseFloat(css.paddingRight) },
    first: first ? { top: first.top, left: first.left, section: start !== block || block!.matches('[data-slot="section"], [data-section-head]') } : null,
    documentOverflow: document.documentElement.scrollWidth - innerWidth,
  }
  })
  const { width, ...rest } = head
  return { ...rest, own: namesItself(measure, width) }
}

/** The rules of the one row that heads a page (docs/design.md), at any width. */
export const expectOneRowHead = async (column: Locator): Promise<OneRowHead> => {
  const head = await readOneRowHead(column)
  expect(head.bar.height, 'the bar is one row').toBe(FRAME.bar.height)
  expect(head.bar.overflow, 'the bar holds everything it draws').toBeLessThanOrEqual(0)
  expect(head.name, 'the page is named').not.toBeNull()
  if (head.own) {
    // One bar tall and right under the bar, as the sidebar's brand row is: the name and the wordmark share a line.
    expect(head.row, 'a centred page names itself').not.toBeNull()
    const own = head.row!, line = own.top + own.height / 2
    expect(own.first, "the head is the page's first row").toBe(true)
    expect(own.top, 'the head starts right under the bar').toBeCloseTo(head.bar.bottom, 0)
    expect(own.height, 'the head is one bar tall').toBeCloseTo(FRAME.bar.height, 0)
    expect(Math.abs(head.name!.middle - line), 'the name centres in the head').toBeLessThanOrEqual(1)
    if (head.wordmark !== null) expect(Math.abs(head.name!.middle - head.wordmark), "the name stands on the wordmark's line").toBeLessThanOrEqual(1)
    expect(Math.abs(head.name!.left - head.content.left), "the name stands over the page's first words").toBeLessThanOrEqual(1)
    if (head.act) {
      expect(head.act.inBar, 'what can be done stands with the name').toBe(false)
      expect(Math.abs(head.act.middle - line), 'the act centres in the head').toBeLessThanOrEqual(1)
      expect(Math.abs(head.act.right - head.content.right), "the act ends on the page's edge").toBeLessThanOrEqual(1)
    }
    return head
  }
  expect(head.row, 'the bar names the page, so the page draws no head').toBeNull()
  // The bar keeps a pixel of its foot for the rule it no longer draws.
  const middle = head.bar.top + (head.bar.height - 1) / 2
  expect(Math.abs(head.name!.middle - middle), 'the name centres in the bar').toBeLessThanOrEqual(1)
  if (head.lead === null) expect(Math.abs(head.name!.left - head.content.left), "the name stands over the page's first words").toBeLessThanOrEqual(1)
  else expect(head.name!.left, "the name follows the sidebar's controls").toBeGreaterThanOrEqual(head.lead)
  if (head.act) {
    expect(Math.abs(head.act.middle - middle), 'the act centres in the bar').toBeLessThanOrEqual(1)
    const end = Math.min(head.content.right, head.tools === null ? Infinity : head.tools - FRAME.bar.actGap)
    expect(Math.abs(head.act.right - end), "the act ends on the page's edge, or before the window's tools").toBeLessThanOrEqual(1)
  }
  return head
}
