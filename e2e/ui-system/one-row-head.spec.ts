import { expect, test, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { ownPageName, pageName, readOneRowHead, selectBarView, settleFrameBar, VIEW_ROW } from './bar-places'
import { openFrame } from './frame-contract-helpers'
import { expectPageHead } from './frame-page-contract'

// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })

/**
 * One row says where you are. The window's bar holds a wide page's name, its
 * views, what narrows it and its act. A page whose column is centred has that
 * row in the page, right under the bar and one bar tall, on the sidebar
 * wordmark's line; in a narrow window the bar names it like every other. The
 * name stands over the page's first words, and at every width each part is
 * reachable: in its row, or in the one place the bar gives it back to.
 */
const WIDTHS = [1920, 1280, 760, 480] as const
const START = FRAME.page.gutter - FRAME.page.canvasGutter

interface HeadedPage {
  readonly name: string
  readonly query: string
  readonly search?: string
  readonly act?: string
  /** Its views, by their value in the bar. */
  readonly views?: readonly string[]
  /** What the page is for: on its name's hover, no longer a sentence over it. */
  readonly about?: RegExp
}
const PAGES: readonly HeadedPage[] = [
  { name: 'Teams', query: 'frame-wall=teams', search: 'Search Teams', act: 'New Team' },
  { name: 'Agents', query: 'frame-wall=agents', search: 'Search Agents', act: 'New Agent…', about: /^Agents — Reusable roles for your Teams\./ },
  { name: 'Customize', query: 'frame-wall=library', search: 'Search skills', act: 'Add skill', views: ['skill', 'mcp', 'plugins'] },
  { name: 'Dashboard', query: 'frame-wall=dashboard', act: 'Refresh', views: ['overview', 'plans', 'spend', 'activity', 'projects'], about: /^Dashboard — .*whole history on this Mac/ },
  { name: 'Flows', query: 'flows-page=list', search: 'Search Flows', act: 'New Flow' },
  { name: 'General', query: 'frame-wall=settings&frame-section=general', about: /^General — Defaults for new conversations/ },
  { name: 'Changes', query: 'frame-wall=changes-review', act: 'Back to the conversation' },
]
const TEAM_VIEWS = ['overview', 'board', 'room'] as const

const barOf = (page: Page) => page.locator('[data-slot="top-bar"]:visible')
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
const expectActEndsFirstRow = async (page: Page, label?: string) => {
  const act = page.locator('[data-page-controls] [data-moves="acts"]:visible')
  await expect(act).toBeInViewport({ ratio: 1 })
  await expect(label === undefined ? act.getByRole('button') : act.getByRole('button', { name: label, exact: true })).toHaveCount(1)
  const row = (await act.locator('..').boundingBox())!, box = (await act.boundingBox())!
  expect(box.x + box.width, 'the act ends its row').toBeCloseTo(row.x + row.width, 0)
}
/** On screen, on top, and taking a press. */
const expectReachable = async (page: Page, label: string) => {
  const control = page.getByRole('button', { name: label, exact: true })
  await expect(control, `${label} stands once`).toHaveCount(1)
  await expect(control).toBeInViewport({ ratio: 1 })
  if (await control.isEnabled()) await control.click({ trial: true })
}

for (const width of WIDTHS) for (const one of PAGES) {
  test(`${one.name} is named, narrowed and acted on from one row at ${width}`, async ({ page }) => {
    await openFrame(page, one.query, 'light', width)
    const bar = barOf(page), column = page.locator('[data-page-destination]:visible [data-slot="page"]').first()
    await expect(pageName(page)).toHaveText(one.name)
    await settleFrameBar(bar)
    // One h1 in its place, over the first words; the act on the page's edge or before More; the first block 16 under the head.
    await expectPageHead(column)
    expect(await noSidewaysScroll(page)).toBe(true)
    if (one.about) await expect(pageName(page)).toHaveAttribute('title', one.about)

    if (one.act) {
      await expectReachable(page, one.act)
      // It leaves the bar last of all. Then it ends the page's first row.
      if (await bar.getByRole('button', { name: one.act, exact: true }).count() === 0) await expectActEndsFirstRow(page, one.act)
    }
    if (one.search) {
      const search = page.getByRole('searchbox', { name: one.search, exact: true })
      await expect(search).toHaveCount(1)
      await expect(search).toBeInViewport({ ratio: 1 })
      // Where the bar has no room for it, it is the page's first row.
      const inBar = await search.evaluate(node => Boolean(node.closest('[data-slot="top-bar"]')))
      if (!inBar) {
        const row = page.locator('[data-slot="page-options"][data-page-controls]:visible').first()
        await expect(row.getByRole('searchbox', { name: one.search, exact: true })).toBeVisible()
        expect((await row.boundingBox())!.y).toBeCloseTo(FRAME.bar.height + START, 0)
      }
      await search.fill('no such thing')
      await expect(search).toHaveValue('no such thing')
      await search.fill('')
    }
    for (const view of one.views ?? []) {
      await selectBarView(page.locator('body'), view)
      await expect(bar.getByRole('heading', { level: 1 }), 'the name stays while the views change').toHaveText(one.name)
      expect(await bar.locator('..').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
  })
}

/** A page whose column is centred names itself in the page: Settings, a project, one Agent, one plugin. */
const CENTRED: readonly { readonly what: string; readonly name: string; readonly query: string; readonly project?: true; readonly back?: string }[] = [
  { what: 'Settings › General', name: 'General', query: 'frame-wall=settings&frame-section=general' },
  { what: 'a project', name: 'harnessdesk-site', query: 'frame-wall=settings&frame-section=workspaces', project: true },
  { what: 'one Agent', name: 'Code reviewer', query: 'frame-wall=agents&frame-detail=agent', back: 'Back to Agents' },
  { what: 'one plugin', name: 'Store release', query: 'frame-wall=plugins&frame-plugin-page=secrets' },
]
for (const one of CENTRED) {
  test(`${one.what} is named on the wordmark's line, and in the bar of a narrow window`, async ({ page }) => {
    await openFrame(page, one.query, 'light', 1440)
    if (one.project) await page.locator('[data-page-destination="settings"]:visible').getByRole('button', { name: new RegExp(`^${one.name}`) }).click()
    const bar = barOf(page), column = page.locator('[data-page-destination]:visible [data-slot="page"]').first()
    const headings = page.locator('h1').filter({ visible: true }), wordmark = page.locator('[data-left-brand] [data-role="wordmark"]:visible')
    const inPage = async () => {
      await expect(ownPageName(page)).toHaveText(one.name)
      await expect(headings, 'one h1').toHaveCount(1)
      await expect(bar.getByRole('heading', { level: 1 }), 'none of it in the bar').toHaveCount(0)
      const name = (await ownPageName(page).boundingBox())!, word = (await wordmark.boundingBox())!
      expect(Math.abs(name.y + name.height / 2 - word.y - word.height / 2), "the name and the wordmark share a line").toBeLessThanOrEqual(1)
      const type = await ownPageName(page).evaluate(node => { const css = getComputedStyle(node); return [css.fontSize, css.lineHeight, css.fontWeight] })
      expect(type, "in the wordmark's size").toEqual(await wordmark.evaluate(node => { const css = getComputedStyle(node); return [css.fontSize, css.lineHeight, css.fontWeight] }))
      expect(type.slice(0, 2)).toEqual(['20px', '28px'])
      await expectPageHead(column)
      if (one.back) {
        const way = (await page.getByRole('button', { name: one.back, exact: true }).boundingBox())!
        expect(name.y + name.height, 'the head comes before the way back').toBeLessThanOrEqual(way.y)
      }
    }
    await inPage()
    await page.setViewportSize({ width: 480, height: 900 })
    await expect(bar.getByRole('heading', { level: 1 })).toHaveText(one.name)
    await expect(headings, 'one h1').toHaveCount(1)
    await expect(page.locator('[data-page-destination]:visible h1'), 'none of it in the page').toHaveCount(0)
    await expect(page.locator('[data-page-destination]:visible [data-page-head]')).toHaveCount(0)
    await settleFrameBar(bar)
    await expectPageHead(column)
    expect(await noSidewaysScroll(page)).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await inPage()
  })
}

test('the bar takes the name over exactly where it is narrow', async ({ page }) => {
  // The sidebar is away under the fold, so the window's width is the bar's.
  await openFrame(page, 'frame-wall=settings&frame-section=general', 'light', FRAME.bar.narrow)
  const bar = barOf(page)
  await expect(ownPageName(page)).toHaveText('General')
  await page.setViewportSize({ width: FRAME.bar.narrow - 1, height: 900 })
  await expect(ownPageName(page)).toHaveCount(0)
  await expect(bar.getByRole('heading', { level: 1 })).toHaveText('General')
})

for (const width of [1440, 480]) test(`every Settings page starts at one distance from its name at ${width}`, async ({ page }) => {
  const starts: Record<string, number> = {}, due: Record<string, number> = {}
  for (const section of ['profile', 'general', 'appearance', 'notifications', 'shortcuts', 'workspaces', 'history', 'storage', 'archive', 'runtimes', 'models', 'hooks', 'extensions', 'permissions', 'browser', 'phone', 'lead']) {
    await openFrame(page, `frame-wall=settings&frame-section=${section}`, 'light', width)
    await expect(pageName(page)).toHaveCount(1)
    await settleFrameBar(barOf(page))
    const head = await readOneRowHead(page.locator('[data-page-destination="settings"]:visible [data-slot="page"]').first())
    starts[section] = Math.round(head.first!.top - (head.row ?? head.bar).bottom)
    due[section] = head.own && head.first!.section ? 2 * START : START
  }
  expect(starts, 'a section 32 under a head on the page, everything else 16').toEqual(due)
})

test('the keyboard goes along with an act that moves between a centred page and the bar', async ({ page }) => {
  await openFrame(page, 'frame-wall=agents&frame-detail=agent', 'light', 1440)
  const start = page.getByRole('button', { name: 'Start a conversation', exact: true })
  const inPage = page.locator('[data-page-head][data-own]').locator(start), inBar = barOf(page).locator(start)
  await inPage.focus()
  await expect(inPage).toBeFocused()
  await page.setViewportSize({ width: 480, height: 900 })
  await expect(inBar).toBeVisible()
  await expect(start, 'it stands once').toHaveCount(1)
  await expect(inBar, 'the same act, where it stands now').toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(inPage).toBeVisible()
  await expect(start, 'it stands once').toHaveCount(1)
  await expect(inPage, 'and back').toBeFocused()
})

for (const width of WIDTHS) for (const view of TEAM_VIEWS) {
  test(`a Team's ${view} is named and acted on from one row at ${width}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=team', 'light', width)
    await selectBarView(page.locator('body'), view)
    const bar = barOf(page), main = page.locator('[data-frame-region="main"]')
    await settleFrameBar(bar)
    const row = (await bar.locator('..').boundingBox())!, region = (await main.boundingBox())!
    expect(row.height).toBe(FRAME.bar.height)
    expect(await bar.locator('..').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
    expect(await noSidewaysScroll(page)).toBe(true)
    // The Team's name is the bar's own title; the page keeps one heading for a screen reader and draws none.
    const headings = page.locator('h1').filter({ visible: true })
    await expect(headings).toHaveCount(1)
    await expect(headings).toHaveClass(/sr-only/)
    await expect(bar.locator('[data-topbar-title]')).toContainText('Retry the checkout call')
    const words = (await bar.locator('[data-topbar-title] [data-slot="text"]').boundingBox())!
    const dot = (await bar.locator('[data-topbar="state"] [data-slot="dot"]').first().boundingBox())!
    expect(dot.x + dot.width, 'the state stands before the name').toBeLessThanOrEqual(words.x)
    const lead = bar.locator('[data-topbar="lead"]').getByRole('button')
    if (await lead.count() === 0) expect(words.x, "the name stands over the view's first words").toBeCloseTo(region.x + FRAME.page.gutter, 0)
    else expect(words.x).toBeGreaterThan((await lead.last().boundingBox())!.x)
    // Every view is reachable from every other.
    for (const other of TEAM_VIEWS) await selectBarView(page.locator('body'), other)
    await selectBarView(page.locator('body'), view)

    const act = bar.locator('[data-bar-act]:visible')
    if (await act.count()) {
      const box = (await act.boundingBox())!, tools = bar.locator('[data-topbar="tools"] button:visible').first()
      const end = Math.min(region.x + region.width - FRAME.page.gutter, (await tools.boundingBox())!.x - FRAME.bar.actGap)
      expect(box.x + box.width, "the act ends on the view's edge, or before the window's tools").toBeCloseTo(end, 0)
    }
    if (view === 'overview') await expectReachable(page, 'Stop run…')
    if (view === 'board') {
      await expectReachable(page, 'New job')
      // Findings and View stand in one low row, whose words start where any page's do.
      const low = page.locator(VIEW_ROW), findings = low.getByRole('button', { name: /^Findings/ })
      expect((await low.boundingBox())!.height).toBe(FRAME.bar.iconButton)
      const first = await findings.evaluate(node => {
        const range = document.createRange(); range.selectNodeContents(node)
        const box = node.getBoundingClientRect(), css = getComputedStyle(node)
        return { left: range.getBoundingClientRect().left, top: box.top + (box.height - parseFloat(css.lineHeight)) / 2 }
      })
      expect.soft(Math.abs(first.left - region.x - FRAME.page.gutter), "the row's first word stands under the name's").toBeLessThanOrEqual(1)
      expect(first.top - row.y - row.height).toBeCloseTo(START, 0)
      await expect(low.getByRole('button', { name: 'View', exact: true })).toBeInViewport({ ratio: 1 })
    }
    if (view === 'room') {
      const layout = bar.getByRole('button', { name: 'Together', exact: true })
      if (await layout.count() === 0) await bar.getByRole('button', { name: 'More', exact: true }).click()
      else await layout.click()
      for (const choice of ['Together', 'Split']) await expect(page.getByRole('menuitemradio', { name: choice, exact: true })).toBeVisible()
    }
  })
}

// With a notice over the Flow, and with the Flow first.
for (const [fixture, query] of [['its notice', 'frame-wall=team'], ['its Flow', 'frame-wall=team-run-recorded']] as const) {
  test(`a Team's Work starts 16 under the bar with ${fixture} first`, async ({ page }) => {
    await openFrame(page, query, 'light', 1280)
    await selectBarView(page.locator('body'), 'overview')
    const main = page.locator('[data-frame-region="main"]')
    const first = fixture === 'its Flow' ? main.getByRole('heading', { name: 'Flow', exact: true })
      : main.locator('[data-slot="rows"]').filter({ hasText: 'This review is waiting to be posted.' })
    await expect(first).toBeVisible()
    const row = (await barOf(page).locator('..').boundingBox())!, box = (await first.boundingBox())!
    expect(box.x).toBeCloseTo((await main.boundingBox())!.x + FRAME.page.gutter, 0)
    expect(box.y - row.y - row.height).toBeCloseTo(START, 0)
  })
}

for (const [name, query, parts] of [
  ['Dashboard', 'frame-wall=dashboard', ['fields', 'views', 'acts']],
  ['Customize', 'frame-wall=library', ['fields', 'views', 'acts']],
  ['a Team', 'frame-wall=team', ['tools', 'acts', 'views']],
] as const) test(`a narrowing bar gives up its parts in one order on ${name}`, async ({ page }) => {
  await openFrame(page, query, 'light', 1280)
  const bar = barOf(page)
  const given = () => bar.evaluate(node => {
    const hidden = (selector: string) => node.querySelector<HTMLElement>(selector)?.hidden ?? false
    return { fields: hidden('[data-bar-fields]'), tools: node.getAttribute('data-fold') === '1', acts: hidden('[data-bar-act]'), views: hidden('[data-bar-views]') }
  })
  const lead = bar.locator('[data-topbar="lead"]').getByRole('button')
  const seen = new Set<number>()
  for (let width = 1280; width >= 320; width -= 40) {
    await page.setViewportSize({ width, height: 900 })
    await settleFrameBar(bar)
    const now = await given(), own = (await bar.locator('..').boundingBox())!.width
    const order = parts.map(part => now[part])
    // Search first, then the tools. A Team's act has a place of its own in the page and goes before the views; a page's
    // act, which has only the first row, goes after them. Never a later one before an earlier.
    expect([...order].sort((a, b) => Number(b) - Number(a)), `${width}: ${JSON.stringify(now)}`).toEqual(order)
    seen.add(order.filter(Boolean).length)
    // Under one width the window's tools and the arrows are in More, whatever this page's bar has room for.
    if (own < FRAME.bar.narrow) {
      if (name === 'a Team') expect(now.tools, `${width}: the tools`).toBe(true)
      await expect(lead, `${width}: the arrows`).toHaveCount(1)
    } else if (width < FRAME.fold.sidebarFloats) await expect(lead, `${width}: the arrows`).toHaveCount(3)
    expect(await bar.locator('..').evaluate(node => node.scrollWidth - node.clientWidth), `${width}px`).toBeLessThanOrEqual(0)
    await expect(bar.getByRole('button', { name: 'More', exact: true })).toBeInViewport({ ratio: 1 })
    if (now.acts && name !== 'a Team') await expectActEndsFirstRow(page)
  }
  expect(seen.size, 'the sweep saw the bar give up more than one part').toBeGreaterThan(1)
  // What the bar gave up is in it again once it fits.
  await page.setViewportSize({ width: 1280, height: 900 })
  await settleFrameBar(bar)
  expect(await given()).toEqual({ fields: false, tools: false, acts: false, views: false })
})

test('between a narrow bar and a wide one a Team keeps Stop run… and its three views in the bar', async ({ page }) => {
  await openFrame(page, 'frame-wall=team', 'light', 1050)
  const bar = barOf(page), more = bar.getByRole('button', { name: 'More', exact: true })
  for (const width of [1050, 1000, 940, 880, 820, 780]) {
    await page.setViewportSize({ width, height: 900 })
    await settleFrameBar(bar)
    await expect(bar.getByRole('tab'), `${width}: the views`).toHaveCount(3)
    const act = bar.getByRole('button', { name: 'Stop run…', exact: true })
    await expect(act, `${width}: the act`).toBeInViewport({ ratio: 1 })
    // Once the tools are in More nothing of the bar stands over the right column, so the act goes on to the bar's end.
    if (await bar.getAttribute('data-fold') === '1') {
      const box = (await act.boundingBox())!, end = (await more.boundingBox())!
      expect(end.x - box.x - box.width, `${width}: no room kept over the column`).toBeCloseTo(FRAME.bar.actGap, 0)
    }
  }
})

test('the keyboard goes along with an act that moves between the bar and the page', async ({ page }) => {
  await openFrame(page, 'frame-wall=team', 'light', 1440)
  await selectBarView(page.locator('body'), 'overview')
  const bar = barOf(page), inBar = bar.getByRole('button', { name: 'Stop run…', exact: true }), inPage = page.locator('[data-act-in-page]').getByRole('button', { name: 'Stop run…', exact: true })
  await inBar.focus()
  await expect(inBar).toBeFocused()
  await page.setViewportSize({ width: 480, height: 900 })
  await expect(inPage).toBeVisible()
  await expect(inBar).toHaveCount(0)
  await expect(inPage, 'the same act, where it stands now').toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(inPage).toHaveCount(0)
  await expect(inBar, 'and back').toBeFocused()
})

for (const [view, label, query] of [['overview', 'Stop run…', 'frame-wall=team'], ['board', 'New job', 'frame-wall=team-run-recorded']] as const) {
  test(`${label} leaves its mark in a narrow bar while its place in the page is out of sight`, async ({ page }) => {
    await openFrame(page, query, 'light', 480)
    await selectBarView(page.locator('body'), view)
    const bar = barOf(page), place = page.locator('[data-act-in-page]'), mark = bar.locator('[data-bar-mark]').getByRole('button', { name: label, exact: true })
    await expect(place.getByRole('button', { name: label, exact: true })).toBeInViewport({ ratio: 1 })
    await expect(mark, 'one act, one place').toHaveCount(0)
    // The page is short in this fixture: make its view low enough to scroll the act away.
    await page.setViewportSize({ width: 480, height: 460 })
    await place.evaluate(node => {
      let box = node.parentElement
      while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
      if (!box) throw new Error('nothing around the act scrolls')
      box.scrollTop = box.scrollHeight
    })
    await expect(place).not.toBeInViewport()
    await expect(mark).toBeVisible()
    await expect(mark).toBeInViewport({ ratio: 1 })
    await settleFrameBar(bar)
    expect(await bar.locator('..').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
    expect((await mark.boundingBox())!.x + (await mark.boundingBox())!.width).toBeLessThanOrEqual((await bar.getByRole('button', { name: 'More', exact: true }).boundingBox())!.x)
    await mark.click()
    await expect(page.getByRole(view === 'overview' ? 'alertdialog' : 'dialog')).toBeVisible()
  })
}

test("a Team's chat layouts are the first rows of More once the bar has no room for them", async ({ page }) => {
  await openFrame(page, 'frame-wall=team', 'light', 480)
  await selectBarView(page.locator('body'), 'room')
  await barOf(page).getByRole('button', { name: 'More', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByText('Chats', { exact: true })).toBeVisible()
  const rows = await menu.locator('[role^="menuitem"]').allInnerTexts()
  expect(rows.slice(0, 2).map(row => row.trim())).toEqual(['Together', 'Split'])
  await menu.getByRole('menuitemradio', { name: 'Split', exact: true }).click()
  await expect(page.locator('[data-slot="side-by-side-names"]')).toBeVisible()
})

for (const [query, selector] of [['frame-wall=library', '[data-topbar="name"] h1'], ['frame-wall=team', '[data-topbar-title] [data-slot="text"]']] as const) {
  test(`a name is a section heading and a narrow bar says it a step smaller (${query})`, async ({ page }) => {
    await openFrame(page, query, 'light', 1280)
    const name = barOf(page).locator(selector)
    const type = () => name.evaluate(node => { const css = getComputedStyle(node); return [css.fontSize, css.lineHeight, css.fontWeight === css.getPropertyValue('--hd-weight-semibold').trim()] })
    await expect(name).toHaveAttribute('data-role', 'section')
    expect(await type()).toEqual(['16px', '24px', true])
    await page.setViewportSize({ width: 480, height: 900 })
    await expect.poll(type).toEqual(['14px', '20px', true])
  })
}

test('history stays reachable in More once the bar is narrow', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard', 'light', 480)
  const bar = barOf(page)
  await expect(bar.locator('[data-topbar="lead"]').getByRole('button')).toHaveCount(1)
  await expect(bar.getByRole('button', { name: 'Show sidebar', exact: true })).toBeVisible()
  await bar.getByRole('button', { name: 'More', exact: true }).click()
  for (const label of ['Back', 'Forward']) await expect(page.getByRole('menu').getByRole('menuitem', { name: label, exact: true })).toBeVisible()
})
