import { expect, type Locator, type Page } from '@playwright/test'
import { installFramePreviewFixture } from './frame-preview-fixture'
import { FRAME } from '../../packages/ui/src/design/frame'
import { applyPageFrameActions, type PageFrameActions } from './frame-page-actions'
import { pageChoiceFor } from './frame-actions'
import { expectOneRowHead, ownPageName, PAGE_CONTROLS, pageName, settleFrameBar, VIEW_ROW } from './bar-places'
export const expectSettingsChrome = async (page: Page, width: number): Promise<void> => {
  const bar = page.locator('[data-slot="top-bar"]:visible')
  await expect(bar).toHaveCount(1)
  await expect(bar.locator('[data-topbar-title]')).toHaveCount(0)
  // Named once: on the page itself, or by the bar once that is narrow.
  await expect(pageName(page)).toHaveText(/\S/)
  await expect(ownPageName(page)).toHaveCount((await bar.locator('..').boundingBox())!.width >= FRAME.bar.narrow ? 1 : 0)
  await expect(bar.locator('..')).toHaveJSProperty('clientHeight', FRAME.bar.height)
  if (width >= FRAME.fold.sidebarFloats) {
    await expect(bar.locator('[data-topbar="lead"] button')).toHaveCount(0)
    const top = page.locator('[data-left-top]:visible')
    await expect(top).toBeVisible()
    expect((await top.boundingBox())!.height).toBe(FRAME.bar.height)
    await expect(top.locator('button:visible')).toHaveCount(1)
    await expect(top.locator('button:visible')).toHaveAccessibleName(/^(Hide|Show) sidebar$/)
    await expect(top.locator('[data-left-history], [aria-label="Search everything"]')).toHaveCount(0)
  } else {
    // With the column folded, the bar carries the way out of Settings beside the way back to the column.
    const lead = bar.locator('[data-topbar="lead"] button')
    await expect(lead).toHaveCount(2)
    await expect(lead.first()).toHaveAccessibleName('Show sidebar')
    await expect(lead.last()).toHaveText('Back')
  }
  await expect(bar.locator('[data-topbar="place"] button')).toHaveCount(0)
  await expect(bar.getByRole('button', { name: 'Search everything', exact: true })).toHaveCount(0)
  await expect(bar.getByRole('button', { name: 'Back', exact: true })).toHaveCount(width >= FRAME.fold.sidebarFloats ? 0 : 1)
  await expect(bar.getByRole('button', { name: 'Forward', exact: true })).toHaveCount(0)
}
/**
 * A page has one head and one h1, its name, over its first words: in the
 * window's bar, or in the page's own first row where its column is centred.
 * What the page holds starts 16 under that head; under a head of its own a
 * section keeps the 32 it stands from everything before it.
 */
export const expectPageHead = async (column: Locator): Promise<void> => {
  const head = await expectOneRowHead(column)
  expect(head.names.map(name => [name.inBar, name.role]), "the page's one h1 is its name, in its place").toEqual([[!head.own, head.own ? 'page' : 'section']])
  const start = FRAME.page.gutter - FRAME.page.canvasGutter
  expect(head.first!.top - (head.row ?? head.bar).bottom, head.own && head.first!.section ? 'the first section starts 32 under the head' : 'the first block starts 16 under the head')
    .toBeCloseTo(head.own && head.first!.section ? 2 * start : start, 0)
}
export const measureDestination = async (page: Page, query: string, widthKind: 'reading' | 'settings' | 'wide' | 'canvas', theme: 'light' | 'dark', width: number, actions: PageFrameActions = {}): Promise<void> => {
  await installFramePreviewFixture(page)
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(`/preview.html?${query}&theme=${theme}`)
  await page.evaluate(() => document.fonts.ready)
  await applyPageFrameActions(page, actions)
  const destination = page.locator('[data-page-destination]:visible')
  await expect(destination).toHaveCount(1)
  // Legacy URLs may resolve to another page; measure the destination the person reached.
  const settings = await destination.getAttribute('data-page-destination') === 'settings'
  const bar = page.locator('[data-slot="top-bar"]:visible')
  if (settings) await expectSettingsChrome(page, width)
  else {
    await expect(bar).toHaveCount(1)
    expect((await bar.locator('..').boundingBox())!.height).toBe(FRAME.bar.height)
    await expect(bar.locator('[data-work-tool]')).toHaveCount(0)
    await expect(bar.locator('[data-topbar="view"] button')).toHaveCount(0)
    const more = bar.locator('[data-topbar="more"] button')
    if (actions.more === 'absent') await expect(more).toHaveCount(0)
    else await expect(more).toBeVisible()
    await expect(bar.locator('[data-topbar-title]')).toHaveCount(0)
    if (actions.more !== 'absent') {
      const moreBox = (await more.boundingBox())!
      expect(Math.abs(moreBox.x + moreBox.width - (width - FRAME.bar.pad))).toBeLessThanOrEqual(1)
    }
  }
  const leftTop = page.locator('[data-left-top]:visible')
  if (!settings && await leftTop.count()) {
    const topBox = (await leftTop.boundingBox())!, barBox = (await bar.locator('..').boundingBox())!
    expect(topBox.height).toBe(FRAME.bar.height)
    expect(Math.abs(topBox.y + topBox.height - barBox.y - barBox.height)).toBeLessThanOrEqual(1)
  }
  const column = page.locator(`[data-page-destination]:visible [data-slot="page"][data-width="${widthKind}"]`).first()
  await expect(column).toBeVisible()
  await settleFrameBar(bar)
  await expectPageHead(column)
  const value = await column.evaluate(element => {
    const css = getComputedStyle(element), box = element.getBoundingClientRect()
    const host = element.parentElement!, outer = host.getBoundingClientRect()
    // The scroll box keeps its scrollbar's strip whether or not it scrolls, and
    // the page takes that much out of its own end inset.
    const available = outer.width, strip = outer.width - host.clientWidth
    const left = parseFloat(css.paddingLeft), right = parseFloat(css.paddingRight)
    const contentLeft=box.left+left,contentRight=box.right-right
    return { width: box.width - left - right, available, strip, left, right,
      top: parseFloat(css.paddingTop), centre: (contentLeft + contentRight) / 2 - (outer.left + available / 2),
      edges: [...element.children].filter(child => getComputedStyle(child).display !== 'none' && child.getClientRects().length > 0)
        .map(child => {
          const childBox=child.getBoundingClientRect()
          return {offset:childBox.left-contentLeft,empty:child.matches('[data-slot="empty-state"]'),centre:(childBox.left+childBox.right)/2-(contentLeft+contentRight)/2}
        }) }
  })
  const gutter = widthKind === 'canvas' ? FRAME.page.canvasGutter : FRAME.page.gutter
  // Every page starts 16 under the bar that names it; a dense canvas keeps its own frame unless it asks for the page's.
  const top = widthKind === 'canvas' && actions.expectedTopInset !== 'page' ? gutter : FRAME.page.gutter - FRAME.page.canvasGutter
  expect([value.left, value.right + value.strip, value.top]).toEqual([gutter, gutter, top])
  const expected = widthKind === 'canvas' ? value.available - 2 * gutter
    : Math.min(FRAME.page[widthKind], value.available - 2 * gutter)
  expect(value.width).toBeCloseTo(expected, 0)
  expect(Math.abs(value.centre)).toBeLessThanOrEqual(1)
  expect(value.edges.length).toBeGreaterThan(0)
  for (const edge of value.edges) {
    if (edge.empty) expect(Math.abs(edge.centre), 'an empty state is centred in the page column').toBeLessThanOrEqual(1)
    else expect(Math.abs(edge.offset), 'every top-level block starts on the column edge').toBeLessThanOrEqual(1)
  }
  const textEdges = await column.evaluate(root => [...root.querySelectorAll('[data-slot="rows"], [data-slot="summary-list"], [data-slot="section"]')].flatMap(surface => {
    const leaves = [...surface.querySelectorAll('[data-slot="row-title"], [data-slot="section-head"] [data-section-name], [data-slot="summary-key"], [data-slot="section-footer"] [data-slot="text"]')]
      .filter(element => element.getClientRects().length > 0 && element.closest('[data-slot="rows"], [data-slot="summary-list"], [data-slot="section"]') === surface)
    return leaves.length > 1 ? [leaves.map(element => element.getBoundingClientRect().left)] : []
  }))
  for (const edges of textEdges) for (const edge of edges) expect(Math.abs(edge - edges[0]!), 'head, row and footer text keep one left edge').toBeLessThanOrEqual(1)
  await expect(page.locator('[data-frame-region="right"]:visible [data-slot="tool-body"]')).toHaveCount(0)
  await expect(page.locator('[data-slot="status-bar"]')).toHaveCount(0)
  await expect(page.locator('[data-frame-region="right"]:visible')).toHaveCount(0)
  for (const control of await bar.locator('button:visible, a:visible, input:visible, select:visible, textarea:visible, [role="tab"]:visible, [role="button"]:visible').all()) {
    expect(await control.evaluate(element => getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}
export const expectDestinationTab = async (page: Page, value: string): Promise<void> => {
  if (await page.getByRole('tablist', { name: 'Team views', exact: true }).count()) {
    const primary = value === 'run' || value === 'work' ? 'overview' : value === 'findings' ? 'board' : value
    if (value === 'runs' || value === 'receipt') {
      await expect(page.getByRole('button', { name: 'Back to Work', exact: true })).toBeVisible()
    } else {
      await expect(page.locator(`[data-bar-tab="${primary}"]:visible`)).toHaveAttribute('aria-selected', 'true')
      if (value === 'board' || value === 'findings') {
        const findings = page.locator(VIEW_ROW).getByRole('button', { name: /^Findings(?:\s|$)/ })
        await expect(findings).toBeVisible()
        await expect(findings).toHaveAttribute('aria-pressed', String(value === 'findings'))
      }
    }
    return
  }
  if (value === 'skill' || value === 'mcp') {
    await expect(page.locator('[data-slot="top-bar"]:visible').getByRole('tablist', { name: 'Customize sections', exact: true })
      .getByRole('tab', { name: value === 'skill' ? 'Skills' : 'MCP', exact: true })).toHaveAttribute('aria-selected', 'true')
    return
  }
  const choice = pageChoiceFor(value)
  await page.locator(PAGE_CONTROLS).getByTitle(choice.title, { exact: true }).click()
  const item = page.getByRole('menuitemradio').filter({ has: page.getByText(choice.label, { exact: true }) })
  await expect(item).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
}

export const expectPageJourney = async (page: Page, label: string, kind: string, width = 1440, options: { readonly opener?: 'review' } = {}): Promise<void> => {
  await installFramePreviewFixture(page)
  await page.setViewportSize({width,height:900})
  await page.goto(`/preview.html?frame-wall=navigation${options.opener==='review'?'&frame-review=1':''}&theme=light`)
  const reveal = async () => { if(width < FRAME.fold.sidebarFloats) await page.getByRole('button',{name:'Show sidebar',exact:true}).click() }
  if (options.opener !== 'review') await reveal()
  const column = page.locator('[data-left-column]:visible')
  const columnChrome = async () => {
    expect((await column.boundingBox())!.y).toBe(0)
    expect((await column.locator('[data-left-top]').boundingBox())!.height).toBe(FRAME.bar.height)
    const colors = await column.evaluate(node => {
      const paint = (element:Element):string => {
        const color=getComputedStyle(element).backgroundColor
        return color==='rgba(0, 0, 0, 0)' || color==='transparent' ? element.parentElement ? paint(element.parentElement) : color : color
      }
      const expected=document.createElement('div');expected.style.background='var(--hd-sidebar)';node.append(expected)
      const result=[paint(node),paint(node.querySelector('[data-left-top]')!),getComputedStyle(expected).backgroundColor]
      expected.remove();return result
    })
    expect(colors[0]).toBe(colors[2]);expect(colors[1]).toBe(colors[2])
    expect(await column.locator('[data-left-top] button').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label'))))
      .toEqual(['Hide sidebar','Search everything','Back','Forward','Conversation mode','Editor mode'])
    await expect(column.getByText('Back to app',{exact:true})).toHaveCount(0)
    if(options.opener==='review')await expect(column.locator('[data-left-settings]:visible')).toHaveCount(0)
  }
  if (options.opener !== 'review') await columnChrome()
  const remembered = page.locator('[data-slot="retained-work"] [data-pane-id]').first()
  await remembered.evaluate(node => { node.setAttribute('data-page-journey','remembered') })
  const door = label === 'Settings'
    ? column.locator('[data-left-seat]').getByRole('button',{name:label,exact:true})
    : column.locator('[aria-label="Main sections"]').getByRole('button',{name:label,exact:true})
  const composer = page.locator('[data-slot="composer-text"]:visible')
  if (options.opener === 'review') {
    await composer.fill('Keep this review draft')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('harnessdesk:review')))
  } else await door.click()
  await expect(page.locator(`[data-page-destination="${kind}"]:visible`)).toHaveCount(1)
  await expect(page.locator('[data-slot="app-window"]:visible')).toHaveCount(0)
  await reveal();await columnChrome()
  await expect(column.locator('[data-left-settings]:visible')).toHaveCount(kind === 'settings' ? 1 : 0)
  if (kind !== 'settings' && options.opener!=='review') await expect(door).toHaveAttribute('aria-current','page')
  const back = column.locator('[data-left-top]').getByRole('button',{name:'Back',exact:true})
  const forward = column.locator('[data-left-top]').getByRole('button',{name:'Forward',exact:true})
  await expect(back).toBeEnabled();await back.click()
  await expect(page.locator('[data-slot="retained-work"]')).toBeVisible()
  await expect(remembered).toHaveAttribute('data-page-journey','remembered')
  if (options.opener==='review') await expect(composer).toHaveValue('Keep this review draft')
  await reveal();await columnChrome()
  await expect(forward).toBeEnabled();await forward.click()
  await expect(page.locator(`[data-page-destination="${kind}"]:visible`)).toHaveCount(1)
  await reveal();await columnChrome()
  if (options.opener === 'review') {
    await column.getByRole('button', {name:'New session',exact:true}).click()
    await expect(page.locator('[data-slot="retained-work"]')).toBeVisible()
    await reveal()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('harnessdesk:review')))
    await expect(page.locator('[data-page-destination="changes-review"]:visible')).toHaveCount(1)
    if (width < FRAME.fold.sidebarFloats && await column.count() === 0) await reveal()
    await column.locator('[data-region="session-row"] [data-slot="sidebar-menu-button"]').first().click()
    await expect(page.locator('[data-slot="retained-work"]')).toBeVisible()
  }

}
