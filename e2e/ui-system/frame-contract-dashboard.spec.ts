import { expectPageHead, expectPageJourney } from './frame-page-contract'
import { ownPageName, selectBarView, settleFrameBar } from './bar-places'
import { expect, test } from '@playwright/test'
import { choosePage, pageChoice, pageChoiceItems } from './page-choice'
import { FRAME } from '../../packages/ui/src/design/frame'
import { PREVIEW_ROOT } from '../../packages/ui/src/preview/sidebar-fixture'
import { WALL_TIME } from './frame-wall-destinations'
import { applyFrameActions } from './frame-actions'
import { openFrame, resolvedPx, layoutDestinations } from './frame-contract-helpers'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })

test('Plans moves the same description into the open row as the table narrows', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=plans', 'light', 1440)
  const table = page.locator('[data-dashboard-table="plans"]')
  const row = table.locator('tbody tr').first()
  const summary = row.locator('td:first-child [data-role="meta"]').last()
  await expect(summary).toBeVisible()
  const description = await summary.innerText()
  expect(description.trim().length).toBeGreaterThan(0)
  const toggle = row.getByRole('button', { name: /^Details for / })
  await toggle.click()
  const expanded = table.locator('[data-plan-description]')
  await expect(expanded).toBeHidden()
  for (const width of [680, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(summary).toBeHidden()
    await expect(expanded).toBeVisible()
    await expect(expanded).toHaveText(description)
    const right = await toggle.evaluate(button =>
      button.closest('table')!.getBoundingClientRect().right - button.getBoundingClientRect().right)
    expect(right).toBeCloseTo(await resolvedPx(page, '--hd-inset-row'), 0)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(summary).toBeVisible()
  await expect(expanded).toBeHidden()
})

test('Usage tabs, account actions and axis labels fit a narrow Dashboard', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 360)
  const dashboard = page.locator('[data-page-destination="dashboard"]:visible')
  const bar = page.locator('[data-slot="top-bar"]:visible')
  await settleFrameBar(bar)
  // Five views do not fit beside the name here: the bar says the one that is on, and its arrow opens all of them.
  const views = bar.getByRole('button', { name: 'Dashboard views: Overview', exact: true })
  await expect(views).toBeVisible()
  await expect(bar.getByRole('tab')).toHaveCount(0)
  const pastBar = async (part: typeof views) => Math.max(...await part.evaluate(node => {
    const box = node.getBoundingClientRect(), row = node.closest('[data-slot="top-bar"]')!.getBoundingClientRect()
    return [row.left - box.left, box.right - row.right]
  }))
  expect(await pastBar(views), 'the views stay inside the bar').toBeLessThanOrEqual(0)
  // The act is the last to go: here it ends the page's first row, after the choice.
  await expect(bar.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0)
  const first = dashboard.locator('[data-slot="page-options"][data-page-controls]').first(), act = first.locator('[data-moves="acts"]').getByRole('button', { name: 'Refresh', exact: true })
  await expect(act).toBeInViewport({ ratio: 1 })
  const firstBox = (await first.boundingBox())!, actBox = (await act.boundingBox())!
  expect(actBox.x + actBox.width).toBeCloseTo(firstBox.x + firstBox.width, 0)
  expect(await pastBar(bar.getByRole('button', { name: 'More', exact: true })), 'More stays inside the bar').toBeLessThanOrEqual(0)
  await views.click()
  expect((await page.getByRole('menuitemradio').allInnerTexts()).map(text => text.trim())).toEqual(['Overview', 'Plans', 'Spend', 'Activity', 'Projects'])
  await page.keyboard.press('Escape')

  const details = dashboard.getByRole('button', { name: /^View plan details/ })
  await expect(details.first()).toBeVisible()
  for (const action of await details.all()) {
    const spill = await action.evaluate(button => {
      const bounds = button.getBoundingClientRect()
      const foot = button.closest('[data-slot="account-foot"]')!.getBoundingClientRect()
      return Math.max(foot.top - bounds.top, bounds.bottom - foot.bottom)
    })
    expect(spill, 'the Details action fits inside its footer').toBeLessThanOrEqual(1)
  }

  await selectBarView(page.locator('body'), 'spend')
  const chart = dashboard.locator('[data-slot="day-columns"]').first()
  const ticks = chart.locator(':scope > div > [aria-hidden="true"] > span')
  await expect(ticks).toHaveCount(3)
  const spill = await ticks.evaluateAll(labels => {
    const frame = labels[0]!.closest('[data-slot="day-columns"]')!.getBoundingClientRect()
    return Math.max(...labels.flatMap(label => {
      const bounds = label.getBoundingClientRect()
      return [frame.top - bounds.top, bounds.bottom - frame.bottom]
    }))
  })
  expect(spill, 'the extreme axis labels leave the date row clear').toBeLessThanOrEqual(1)
})

test('FIX3 Dashboard figures share one treatment and value baseline', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 1440)
  const facts = page.locator('[aria-label="What it cost, in brief"] [data-slot="stat"]')
  await expect(facts).toHaveCount(4)
  const geometry = await facts.evaluateAll(nodes => nodes.map(node => {
    // The value follows its label; the size comes from the stat token, not a fixed utility class.
    const value = node.querySelector<HTMLElement>('[data-slot="stat-label"] + div')!
    return { treatment: (node as HTMLElement).dataset['variant'], top: value.getBoundingClientRect().top }
  }))
  expect(new Set(geometry.map(item => item.treatment)).size, 'all four overview figures use one stat treatment').toBe(1)
  expect(Math.max(...geometry.map(item => item.top)) - Math.min(...geometry.map(item => item.top)), 'all four values share a baseline').toBeLessThanOrEqual(1)
})

test('Overview puts the Plans action in the account section header', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 1440)
  const heading = page.locator('[aria-label="What is left"] [data-slot="section-head"]')
  const plans = heading.getByRole('button', { name: 'See all in Plans' })
  await expect(plans).toBeVisible()
  await plans.click()
  await expect(page.locator('[data-dashboard-table="plans"]')).toBeVisible()
})

test('FIX3 complete period qualifier sits beside its figure', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=spend', 'light', 1440)
  await page.getByRole('button', { name: 'Usage details', exact: true }).click()
  const qualifiers = page.locator('[data-page-destination="dashboard"]:visible').getByText('so far', { exact: true })
  // Today is always complete. The fixture's weekend gaps count back from the real date, so on some days
  // "Last 7 days" is complete too; every qualifier shown must sit beside its own figure.
  await expect(qualifiers.first()).toBeVisible()
  for (const node of await qualifiers.all()) {
    const positions = await node.evaluate(node => {
      const stat = node.closest('[data-slot="stat"]')!
      const figure = stat.querySelector<HTMLElement>('[data-role="metric"]')!
      return { figure: figure.getBoundingClientRect().toJSON(), qualifier: node.getBoundingClientRect().toJSON() }
    })
    expect(positions.qualifier.left, 'the qualifier follows the value').toBeGreaterThanOrEqual(positions.figure.right - 1)
    expect(positions.qualifier.top, 'the qualifier shares the figure line').toBeLessThan(positions.figure.bottom)
  }
})

{

  for (const [item0, [tab, sections]] of ([
    ['spend', ['Usage by day', 'Where it went']],
    ['activity', ['When it ran']],
  ] as const).entries()) test(`FIX3 section choices live in the same page head across Dashboard tabs [item ${[item0].join('-')}]`, async ({ page }) => {

    await openFrame(page, `frame-wall=dashboard&frame-view=${tab}`, 'light', 1440)
    for (const title of sections) {
      const section = page.locator(`[aria-label="${title}"]`)
      const headOptions = section.locator('[data-slot="section-head"] [data-slot="page-options"]')
      await expect(headOptions).toHaveCount(1)
      await expect(section.locator(':scope > [data-slot="rows"]')).toHaveCount(0)
    }


  })
}

test('FIX3 Plans status chips fit their words in the Status column', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=plans', 'light', 1440)
  const statuses = page.locator('[data-dashboard-table="plans"] tbody td:nth-child(2) [data-slot="chip"]')
  await expect(statuses.filter({ hasText: 'Signed in' }).first()).toBeVisible()
  await expect(statuses.filter({ hasText: 'May run out early' }).first()).toBeVisible()
  const measurements = await statuses.evaluateAll(nodes => nodes.map(node => {
    const text = node.querySelector('[data-slot="text"]') ?? node
    return { label: text.textContent?.trim(), client: text.clientWidth, scroll: text.scrollWidth, column: node.closest('td')?.getBoundingClientRect().width ?? 0 }
  }))
  for (const fits of measurements) {
    expect(fits.client, fits.label).toBeGreaterThan(0)
    expect(fits.scroll, fits.label).toBeLessThanOrEqual(fits.client + 1)
    expect(fits.column, 'the Status column leaves room for the whole chip').toBeGreaterThanOrEqual(152)
  }
})

test('FIX3 Projects warning spans the usage table', async ({ page }) => {
  await openFrame(page, 'frame-wall=dashboard&frame-view=projects&amounts=unknown', 'light', 1440)
  const warning = page.locator('[data-slot="alert"]').filter({ hasText: 'Amounts are unknown for this range' })
  const table = page.locator('[data-dashboard-table="insight"]')
  await expect(warning).toBeVisible()
  await expect(table).toBeVisible()
  const [banner, attribution] = await Promise.all([warning.boundingBox(), table.boundingBox()])
  expect(Math.abs(banner!.x - attribution!.x), 'the range warning and attribution table share a left edge').toBeLessThanOrEqual(1)
  expect(Math.abs(banner!.x + banner!.width - attribution!.x - attribution!.width), 'the range warning and attribution table share a right edge').toBeLessThanOrEqual(1)
})

test('FIX3 year heatmap cells follow weekday labels and keep a partial first week', async ({ page }) => {
  await page.clock.install({ time: WALL_TIME })
  await openFrame(page, 'frame-wall=dashboard&frame-view=activity', 'light', 1440)
  await choosePage(page, 'Show by', 'Last 12 months')
  const geometry = await page.locator('[role="group"][aria-label="Tokens or cost per day, last 12 months"]').evaluate(grid => {
    const labels = [...grid.querySelectorAll<HTMLElement>('[class*="header"]')]
    const first = [...grid.querySelectorAll<HTMLElement>('[data-level], [data-state]')]
      .filter(cell => cell.style.gridRow === '8').sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0]!
    const blanks = [...grid.querySelectorAll<HTMLElement>('[aria-hidden="true"]')]
      .filter(cell => !cell.hasAttribute('data-level') && !cell.hasAttribute('data-state') && cell.style.gridColumn === '2' && Number(cell.style.gridRow) >= 2 && Number(cell.style.gridRow) <= 8)
    const labelEdge = Math.max(...labels.map(label => label.getBoundingClientRect().right + Number.parseFloat(getComputedStyle(label).marginRight)))
    return { labelEdge, firstCell: first.getBoundingClientRect().left, leadingBlanks: blanks.length }
  })
  expect(geometry.firstCell, 'cells start after the weekday labels').toBeGreaterThanOrEqual(geometry.labelEdge)
  expect(geometry.leadingBlanks, 'the partial first week is blank before its weekend').toBeGreaterThan(0)
})

test.describe('FIX4 Dashboard contracts', () => {
  test('Overview captions and figure labels share their text baseline', async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=overview&frame-unpriced-paid=1', 'light', 1440)
    const geometry = await page.locator('[aria-label="What it cost, in brief"]').evaluate(root => {
      const figures = [...root.querySelectorAll<HTMLElement>('[data-slot="stat"]')]
      const paid = figures[0]!.querySelector<HTMLElement>('[data-slot="stat-label"]')!
      const paidText = document.createRange()
      paidText.selectNodeContents(paid)
      const link = [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Set plan prices'))!
      const linkText = document.createRange()
      linkText.selectNodeContents(link)
      const labelTops = figures.map(figure => {
        const label = figure.querySelector<HTMLElement>('[data-slot="stat-label"]')!
        const firstLabel = label.firstElementChild ?? label
        const text = document.createRange()
        text.selectNode([...firstLabel.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!)
        return text.getBoundingClientRect().top
      })
      return { paidEdge: paidText.getBoundingClientRect().left, linkEdge: linkText.getBoundingClientRect().left, labelTops }
    })
    expect(Math.abs(geometry.linkEdge - geometry.paidEdge), 'Set plan prices begins at the Paid text edge').toBeLessThanOrEqual(1)
    expect(Math.max(...geometry.labelTops) - Math.min(...geometry.labelTops), 'all Overview figure labels share a baseline').toBeLessThanOrEqual(1)
  })

  test('Overview selection follows the pressed measure and the figure keeps its inset from the hover plate', async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', 1440)
    const turns = page.locator('[aria-label="What it cost, in brief"] button').filter({ hasText: 'Turns' })
    await turns.click()
    await expect(page.getByText('Turns per day', { exact: true })).toBeVisible()
    const selected = page.locator('[aria-label="What it cost, in brief"] button[aria-pressed="true"]')
    await expect(selected).toHaveCount(1)
    await expect(turns).toHaveAttribute('aria-pressed', 'true')
    await expect(selected.getByText('Selected', { exact: true })).toHaveCount(0)
    await selected.hover()
    const geometry = await selected.evaluate(button => {
      const label = button.querySelector<HTMLElement>('[data-slot="stat-label"]')!
      const firstLabel = label.firstElementChild ?? label
      const text = document.createRange()
      text.selectNode([...firstLabel.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!)
      return { plateLeft: button.getBoundingClientRect().left, textLeft: text.getBoundingClientRect().left }
    })
    const inset = await resolvedPx(page, '--hd-space-2')
    expect(geometry.textLeft - geometry.plateLeft, 'the figure stands in from the plate by its inset').toBeCloseTo(inset, 1)
  })

  {

    for (const [item0, width] of ([1100, 720]).entries()) test(`four Overview figures never wrap into a lone final row [item ${[item0].join('-')}]`, async ({ page }) => {

      await openFrame(page, 'frame-wall=dashboard&frame-view=overview', 'light', width)
      const rows = await page.locator('[aria-label="What it cost, in brief"] [data-slot="stat-row"]').evaluate(row => {
        const figures = [...row.querySelectorAll<HTMLElement>('[data-slot="stat"]')]
        const sorted = figures.map(figure => figure.getBoundingClientRect().top).sort((a, b) => a - b)
        const grouped: { top: number; count: number }[] = []
        for (const top of sorted) {
          const row = grouped[grouped.length - 1]
          if (row && top - row.top <= 2) row.count += 1
          else grouped.push({ top, count: 1 })
        }
        return grouped.map(row => row.count)
      })
      expect(rows.every(count => count >= 2) && (rows.length === 1 ? rows[0] === 4 : rows.length === 2 && rows.every(count => count === 2)), `four figures at ${width}px do not leave one alone`).toBe(true)


    })
  }

  test('empty Activity shows recorded-day coverage beside its unknown total and omits unsupported summaries', async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=activity&frame-empty-usage=1', 'light', 720)
    const activity = page.getByRole('region', { name: 'When it ran', exact: true })
    const stats = activity.locator('[data-slot="stat"]')
    await expect(stats).toHaveCount(2)
    await expect(stats.nth(0)).toContainText('Tokens')
    await expect(stats.nth(0).locator('[data-role="metric"]')).toHaveText('—')
    await expect(stats.nth(1)).toContainText('Days with records')
    await expect(stats.nth(1).locator('[data-role="metric"]')).toHaveText('0 / 91')
    await expect(activity.getByText('Busiest day', { exact: true })).toHaveCount(0)
    const tops = await stats.evaluateAll(figures => figures.map(figure => Math.round(figure.getBoundingClientRect().top)))
    expect(tops[0]).toBe(tops[1])
  })

  test('empty Projects keeps amount warning and attribution copy in one section surface', async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=projects&frame-empty-usage=1', 'light', 1440)
    const project = PREVIEW_ROOT.split('/').at(-1)!
    const section = page.getByRole('region', { name: `Team usage in ${project}`, exact: true })
    await expect(section.getByText(`No Team usage in ${project} in the last 30 days`, { exact: true })).toBeVisible()
    await expect(section.locator('[data-slot="alert"], [data-slot="rows"], [data-dashboard-table="insight"]')).toHaveCount(0)
    await expect(section.getByRole('button', { name: 'Last 24 hours', exact: true })).toHaveCount(0)
    const geometry = await section.evaluate(node => {
      const page = node.closest('[data-slot="page"]')!
      const css = getComputedStyle(page)
      return { width: node.getBoundingClientRect().width, content: page.getBoundingClientRect().width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) }
    })
    expect(geometry.width, 'the empty section fills the page content').toBeCloseTo(geometry.content, 1)
    expect(geometry.width).toBeLessThanOrEqual(FRAME.page.wide)
  })

  test('Projects view select uses sentence case', async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=projects&frame-empty-usage=1', 'light', 1440)
    expect(await pageChoiceItems(page, 'Project usage view')).toEqual(['By team', 'By agent'])
  })

  for (const destination of layoutDestinations) {
    test(`section headings and controls share a center line on every preview page: ${destination.id}`, async ({ page }) => {
      await openFrame(page, destination.query, 'light', 1440)
      await applyFrameActions(page, destination)
      const offsets = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-section-head], [data-slot="section-head"]')].flatMap(head => {
        const name = head.querySelector<HTMLElement>('[data-section-name], [data-slot="section-name"]')
        const action = head.querySelector<HTMLElement>('[data-slot="section-action"]')
        if (!name || !action || !name.getClientRects().length || !action.getClientRects().length) return []
        return [{ name: name.textContent?.trim() ?? 'section', difference: Math.abs(name.getBoundingClientRect().bottom - action.getBoundingClientRect().bottom) }]
      }))
      for (const offset of offsets) expect(offset.difference, `${destination.id} ${offset.name} title/control centers`).toBeLessThanOrEqual(1)

    })
  }

  test('empty Spend plot message stays inside its ChartCard', async ({ page }) => {
    await openFrame(page, 'frame-wall=dashboard&frame-view=spend&frame-empty-usage=1', 'light', 1440)
    const empty = page.getByText('No usage recorded in this window', { exact: true })
    await expect(empty).toBeVisible()
    await expect(empty.locator('xpath=ancestor::*[@data-slot="chart-card"]')).toHaveCount(1)
  })
})

// E3 owns these appended witnesses. Shared wall replacement belongs to Task 9.
for (const width of [1440, 720]) {
  test(`E3 Dashboard normal column page journey ${width}`, async ({ page }) => {
    await expectPageJourney(page, 'Dashboard', 'dashboard', width)
  })
  test(`E3 Dashboard section heading clears its controls ${width}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=navigation', 'light', width)
    await page.keyboard.press('Meta+u')
    const heading = page.getByText('What is left', { exact: true }).first()
    await expect(heading).toBeVisible()
    const head = heading.locator('xpath=ancestor::*[@data-slot="section-head"]')
    await expect(head).toHaveCount(1)
    const controls = head.getByRole('button', { name: 'See all in Plans' })
    await expect(controls).toHaveCount(1)
    const textBox = await heading.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); const box = range.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height } })
    const controlBox = (await controls.boundingBox())!
    expect(textBox.x + textBox.width <= controlBox.x || controlBox.x + controlBox.width <= textBox.x || textBox.y + textBox.height <= controlBox.y || controlBox.y + controlBox.height <= textBox.y, 'heading text never intersects its switch').toBe(true)
  })
}
test('E3 Dashboard command opens main and Back restores work', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation', 'light')
  await page.keyboard.press('Meta+u')
  await expect(page.locator('[data-page-destination="dashboard"]:visible')).toHaveCount(1)
  await expect(page.locator('[data-slot="app-window"]:visible')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-slot="retained-work"]:visible')).toHaveCount(1)
  await page.keyboard.press('Meta+[')
  await expect(page.locator('[data-page-destination="dashboard"]:visible')).toHaveCount(1)
  await page.keyboard.press('Meta+[')
  await expect(page.locator('[data-slot="retained-work"]:visible')).toHaveCount(1)
})
test('E3 Dashboard More offers the chosen project Terminal', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation', 'light')
  await page.keyboard.press('Meta+u')
  await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitemradio', { name: /Terminal/ })).toHaveCount(1)
})
for (const theme of ['light', 'dark'] as const) for (const width of [2200, 1440, 1100, 720]) {
  for (const view of ['overview', 'plans', 'spend', 'activity', 'projects']) {
    test(`E3 Dashboard ${view} wide column ${width} ${theme}`, async ({ page }) => {
      await openFrame(page, 'frame-wall=navigation', theme, width)
      await page.keyboard.press('Meta+u')
      await expect(page.locator('[data-slot="app-window"]:visible')).toHaveCount(0)
      await selectBarView(page.locator('body'), view)
      const body = page.locator('[data-page-destination="dashboard"]:visible [data-slot="page"][data-width="wide"]')
      await expect(body).toBeVisible()
      const measure = await body.evaluate(node => { const box = node.getBoundingClientRect(), css = getComputedStyle(node), scroller = node.parentElement!, left = scroller.getBoundingClientRect().left; return { width: box.width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight), available: scroller.offsetWidth, strip: scroller.offsetWidth - scroller.clientWidth, padding: [css.paddingLeft, css.paddingRight, css.paddingTop].map(parseFloat), center: (box.left + parseFloat(css.paddingLeft) + box.right - parseFloat(css.paddingRight)) / 2 - left - scroller.offsetWidth / 2 } })
      // The scrollbar's strip is part of the end gutter, and the page starts 16 under the bar that names it.
      expect(measure.padding).toEqual([FRAME.page.gutter, FRAME.page.gutter - measure.strip, FRAME.page.gutter - FRAME.page.canvasGutter])
      await expectPageHead(body)
      expect(measure.width).toBeCloseTo(Math.min(FRAME.page.wide, measure.available - 2 * FRAME.page.gutter), 0)
      expect(Math.abs(measure.center)).toBeLessThanOrEqual(1)
      const bar = page.locator('[data-slot="top-bar"]:visible')
      await expect(bar).toHaveCount(1)
      expect((await bar.locator('..').boundingBox())!.height).toBe(FRAME.bar.height)
      await expect(bar.locator('[data-work-tool], [data-topbar="view"] button')).toHaveCount(0)
      await expect(bar.locator('[data-topbar-title]')).toHaveCount(0)
      const name = bar.getByRole('heading', { level: 1 }), views = bar.getByRole('tablist', { name: 'Dashboard views' })
      await expect(name).toHaveText('Dashboard')
      await expect(body.getByRole('tablist', { name: 'Dashboard views' })).toHaveCount(0)
      const nameBox = (await name.boundingBox())!, viewsBox = (await views.boundingBox())!
      expect(viewsBox.x, 'the views follow the name').toBeGreaterThan(nameBox.x + nameBox.width)
      expect(viewsBox.y + viewsBox.height / 2, 'on its line').toBeCloseTo(nameBox.y + nameBox.height / 2, 0)
      const edges = await body.evaluate(node => { const start = node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft); return [...node.children].filter(child => child.getClientRects().length > 0).map(child => child.getBoundingClientRect().left - start) })
      for (const edge of edges) expect(Math.abs(edge)).toBeLessThanOrEqual(1)
      for (const control of await bar.locator('button:visible').all()) expect(await control.evaluate(node => getComputedStyle(node).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
      await expect(page.locator('[data-frame-region="right"]:visible, [data-slot="status-bar"]')).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    })
  }
}
test('E3 Dashboard keeps scope through Back/Forward and local chart state through page visits', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation', 'light')
  await page.keyboard.press('Meta+u')
  await page.getByRole('tab', { name: 'Spend', exact: true }).click()
  await choosePage(page, 'Group spend by', 'By project')
  const scope = page.getByTitle('Scope the dashboard to one runtime', { exact: true })
  await scope.click()
  const account = page.getByRole('menuitemradio').filter({ hasNotText: 'All runtimes' }).first()
  const name = await account.innerText()
  await account.click()
  const settings = page.locator('[data-page-destination="settings"]:visible')
  await expect(scope).toContainText(name)
  await page.keyboard.press('Meta+,')
  await expect(settings).toHaveCount(1)
  await expect(ownPageName(page)).toHaveText('General')
  await page.keyboard.press('Meta+[')
  await expect(pageChoice(page, 'Group spend by')).toContainText('By project')
  await expect(scope).toContainText(name)
  await page.keyboard.press('Meta+]')
  await expect(settings).toHaveCount(1)
  await expect(ownPageName(page)).toHaveText('General')
})

for (const width of [1440, 720]) test(`E3 Dashboard New session and conversation rows select work ${width}`, async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation', 'light', width)
  const reveal = async () => { if (width < FRAME.fold.sidebarFloats) await page.getByRole('button', { name: 'Show sidebar', exact: true }).click() }
  await page.keyboard.press('Meta+u'); await reveal()
  await page.locator('[data-left-column]:visible').getByRole('button', { name: 'New session', exact: true }).click()
  await expect(page.locator('[data-slot="retained-work"]:visible')).toHaveCount(1)
  await expect(page.locator('[data-page-destination="dashboard"]:visible')).toHaveCount(0)
  await page.keyboard.press('Meta+u'); await reveal()
  const column = page.locator('[data-left-column]:visible')
  await column.locator('[data-region="session-row"] [data-slot="sidebar-menu-button"]').first().click()
  await expect(page.locator('[data-slot="retained-work"]:visible')).toHaveCount(1)
  await expect(page.locator('[data-page-destination="dashboard"]:visible')).toHaveCount(0)
})

for (const theme of ['light', 'dark'] as const) test(`today ring fits inside the heatmap scroller at its right edge in ${theme}`, async ({ page }) => {
  await page.clock.install({ time: WALL_TIME })
  await openFrame(page, 'frame-wall=dashboard&frame-view=activity', theme, 720)
  for (const view of ['Recent weeks', 'Last 12 months', 'By runtime']) {
    await choosePage(page, 'Show by', view)
    const today = page.locator('[data-today]').first()
    await expect(today).toBeVisible()
    const reading = await today.evaluate(cell => {
      const grid = cell.parentElement!, scroller = grid.parentElement!
      scroller.scrollLeft = scroller.scrollWidth
      const cellRect = cell.getBoundingClientRect(), clip = scroller.getBoundingClientRect()
      const shadow = getComputedStyle(cell).boxShadow
      const spread = Number.parseFloat(shadow.match(/0px 0px 0px ([\d.]+)px/)?.[1] ?? '0')
      const cells = [...grid.querySelectorAll<HTMLElement>('[data-level], [data-state]')]
      return { right: cellRect.right, clipRight: clip.right, spread, cellWidth: cellRect.width,
        minWidth: Math.min(...cells.map(item => item.getBoundingClientRect().width)),
        scrolled: scroller.scrollLeft, scrollable: scroller.scrollWidth > scroller.clientWidth }
    })
    expect(reading.spread, `${view} has its today ring`).toBeGreaterThan(0)
    expect(reading.clipRight - reading.right, `${view} reserves the full ring at the scroll end`).toBeGreaterThanOrEqual(reading.spread - 0.1)
    expect(reading.minWidth, `${view} keeps normal cells usable`).toBeGreaterThanOrEqual(8.9)
    if (view === 'By runtime') {
      expect(reading.scrollable).toBe(true)
      expect(reading.scrolled).toBeGreaterThan(0)
    }
  }
})

{
  // Every line inside a plan card starts its first ink on the card's text edge: the heading's mark (or its name when
  // it has none), the figure row and the note. A mark that keeps its slot but paints nothing leaves the name hanging
  // a mark's width in from everything under it, so the mark is also required to paint.
  for (const [name, query] of [
    ['a silent agent on its Settings page', 'frame-wall=settings-runtimes&frame-detail=runtime&frame-silent=Alpha'],
    ['reporting agents on their Settings page', 'frame-wall=settings-runtimes&frame-detail=runtime'],
    ['reporting accounts on the Dashboard', 'frame-wall=dashboard&frame-view=overview'],
  ] as const) for (const theme of ['light', 'dark'] as const) test(`R4 plan card lines share the card's text edge and its mark paints: ${name} (${theme})`, async ({ page }) => {
    await openFrame(page, query, theme, 1440)
    const cards = page.locator('article:has([data-slot="account-foot"])')
    await expect(cards.first()).toBeVisible()
    for (const card of await cards.all()) {
      const edges = await card.evaluate(node => {
        const left = (el: Element | null) => el ? el.getBoundingClientRect().left : null
        const head = node.querySelector('[data-slot="account-head"]')!
        const mark = head.querySelector('[data-slot="account-mark"]')
        const name = head.querySelector(':scope > [data-slot="text"]')
        return { text: node.textContent?.slice(0, 40), head: left(head.firstElementChild), mark: left(mark), name: left(name),
          markRight: mark ? mark.getBoundingClientRect().right : null,
          figure: left(node.querySelector('[data-slot="account-figure"]')), note: left(node.querySelector('[data-slot="account-note"]')),
          foot: left(node.querySelector('[data-slot="account-foot"]')) }
      })
      const edge = edges.foot!
      expect(Math.abs(edges.head! - edge), `${edges.text}: the heading starts on the card's text edge`).toBeLessThanOrEqual(1)
      if (edges.figure !== null) expect(Math.abs(edges.figure - edge), `${edges.text}: the figure row starts on the card's text edge`).toBeLessThanOrEqual(1)
      if (edges.note !== null) expect(Math.abs(edges.note - edge), `${edges.text}: the note starts on the card's text edge`).toBeLessThanOrEqual(1)
      if (edges.mark === null) {
        expect(Math.abs(edges.name! - edge), `${edges.text}: with no mark the name is on the edge`).toBeLessThanOrEqual(1)
        continue
      }
      // The mark paints: a screenshot of its box has more than its ground in it.
      const png = (await card.locator('[data-slot="account-mark"]').screenshot()).toString('base64')
      const inked = await page.evaluate(async data => {
        const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode()
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
        const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, image.width, image.height).data
        let differ = 0
        for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i]! - pixels[0]!) + Math.abs(pixels[i + 1]! - pixels[1]!) + Math.abs(pixels[i + 2]! - pixels[2]!) > 48) differ++
        return differ / (pixels.length / 4)
      }, png)
      expect(inked, `${edges.text}: the heading's mark paints`).toBeGreaterThan(0.1)
    }
  })
}
