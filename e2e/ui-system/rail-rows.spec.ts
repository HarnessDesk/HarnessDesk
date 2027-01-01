import { expect, test, type Locator } from '@playwright/test'

import { openBox } from './composer-box'
import { openFrame } from './frame-contract-helpers'

const RAIL = 'frame-wall=conversation&frame-rail=full&frame-run-command=1'
const card = (rail: Locator, name: string) => rail.getByRole('region', { name, exact: true })

/**
 * The rail is a column to glance down (#2822), so what it promises is geometry:
 * a name is one line however long it is and however long its clock has run,
 * one running server is one row, and every card's readings end on one edge.
 */
for (const theme of ['light', 'dark'] as const) {
  for (const width of [1024, 1440]) test(`rail rows keep one line and one edge at ${width}px in ${theme}`, async ({ page }) => {
    await openFrame(page, RAIL, theme, width)
    const rail = page.locator('[data-frame-region="rail"]:visible')
    if (await rail.count() === 0) await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'Toggle rail', exact: true }).click()
    await expect(rail).toBeVisible()

    const server = card(rail, 'Servers').locator('[data-slot="task-row"]')
    await expect(server).toHaveCount(1)
    await expect(card(rail, 'Background tasks').getByText('terminal-find-preview')).toHaveCount(0)
    await expect(rail.getByRole('button', { name: 'Stop terminal-find-preview', exact: true })).toHaveCount(1)
    await expect(server.locator('[data-tool-row-reading]')).toHaveText('14h')
    await expect(rail.locator('[data-slot="code-block"]')).toHaveCount(0)

    const lines = await rail.locator('[data-tool-row-line]').evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect(), name = node.querySelector('[data-tool-row-name]')!.getBoundingClientRect()
      return { height: Math.round(box.height), inside: name.right <= box.right, readable: name.width >= 80 }
    }))
    expect(lines).toHaveLength(4)
    for (const line of lines) expect(line).toEqual({ height: 28, inside: true, readable: true })

    // A card's summary ends where its rows' words end; one beside an action ends at the action.
    const edges = await rail.locator('[data-slot="tool-section"]').evaluateAll(cards => cards.flatMap(node => {
      const value = node.querySelector('[data-slot="tool-section-value"]')
      if (!value || node.querySelector('[data-slot="tool-section-actions"]')) return []
      const range = document.createRange(); range.selectNodeContents(value)
      return [Math.round(node.getBoundingClientRect().right - range.getBoundingClientRect().right)]
    }))
    expect(edges.length).toBeGreaterThan(3)
    expect(Math.max(...edges) - Math.min(...edges), `card summaries end ${edges.join(', ')}px from the card`).toBeLessThanOrEqual(1)
  })

  test(`Team and Lead rails keep the same row height in ${theme}`, async ({ page }) => {
    for (const query of ['frame-wall=team', 'lead-synthetic=app-shell']) {
      await page.setViewportSize({ width: 1440, height: 1200 })
      await page.goto(`/preview.html?${query}&theme=${theme}`)
      const rows = page.locator('[data-slot="workbench-rail"]:visible [data-slot="list-row"][data-size="sm"]')
      // Work that waits elsewhere arrives after the plan.
      await expect(rows.nth(1)).toBeVisible()
      // A second line, or a title that wraps, is as tall as its words and keeps the same air.
      const heights = await rows.evaluateAll(nodes => nodes.map(node => ({ height: node.getBoundingClientRect().height, words: node.querySelector('[data-slot="list-row-content"]')!.getBoundingClientRect().height })))
      for (const row of heights) expect(row.height, `${query}: ${JSON.stringify(row)}`).toBe(row.words + 8)
      expect(Math.min(...heights.map(row => row.height)), query).toBe(28)
    }
  })

  test(`a long folder, branch or Agent keeps one line, whole on hover, in ${theme}`, async ({ page }) => {
    const lane = 'lane-6f0d2c1e-93b7-4a58-b1c4-2e7d9a5f3c08'
    await openFrame(page, 'frame-wall=conversation&frame-rail=full&frame-lane=1', theme, 1440)
    // A worktree goes by its chat's title; the folder's own name is on the row's hover.
    const chat = 'Add fixtures for the refund path before extending the checkout matrix'
    const rail = page.locator('[data-frame-region="rail"]:visible')
    const facts = rail.locator('[aria-label="Workspace facts"] [data-slot="summary-value"]')
    await expect(facts).toHaveCount(2)
    const agent = rail.locator('[aria-label="Conversation facts"] [data-slot="summary-value"]').first()
    for (const [row, words] of [
      [facts.nth(0), chat], [facts.nth(1), lane],
      [rail.getByRole('button', { name: 'Open latest turn changes', exact: true }).locator('[data-slot="list-row-title"]'), chat],
      [agent, 'Storefront catalogue review and checkout diagnostics'],
    ] as const) {
      // One line of words, on a row as tall as the button that may stand beside it.
      expect(await row.evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(28)
      const name = row.locator('.truncate')
      await expect(name).toHaveText(words)
      expect(await name.evaluate(node => [node.scrollWidth > node.clientWidth, Math.round(node.getBoundingClientRect().height)])).toEqual([true, 20])
      await name.hover()
      await expect(name).toHaveAttribute('title', words)
    }
    await expect(facts.nth(0).locator(`xpath=ancestor-or-self::*[contains(@title, "${lane}")]`)).not.toHaveCount(0)
    // The word that says what kind of folder it is stays beside the cut name.
    await expect(facts.getByText('worktree', { exact: true })).toBeVisible()
  })

  test(`a rail row opens anywhere and finished tasks share a line in ${theme}`, async ({ page }) => {
    await openFrame(page, RAIL, theme, 1440)
    const rail = page.locator('[data-frame-region="rail"]:visible'), tasks = card(rail, 'Background tasks')
    await expect(tasks.locator('[data-slot="task-row"]')).toHaveCount(2)
    await expect(tasks.locator('[data-slot="tool-section-value"]')).toHaveText('1 failed')
    await tasks.getByRole('button', { name: '3 finished tasks', exact: true }).click()
    await expect(tasks.locator('[data-slot="task-row"]')).toHaveCount(5)

    // The pointer lands on the name itself, not on the chevron.
    const server = card(rail, 'Servers').locator('[data-slot="task-row"]'), name = (await server.locator('[data-tool-row-name]').boundingBox())!
    await page.mouse.click(name.x + 20, name.y + name.height / 2)
    await expect(server.locator('[data-slot="code-block-body"]')).toContainText('hmr update')
    // Stop is the row's own control, not part of what opens it.
    await server.getByRole('button', { name: 'Stop terminal-find-preview', exact: true }).click()
    await expect(server.locator('[data-disclosure]')).toHaveAttribute('aria-expanded', 'true')
  })

  test(`context is one blue bar in the rail and the composer, red near the end, in ${theme}`, async ({ page }) => {
    const read = async (percent: number) => {
      await openFrame(page, `${RAIL}&frame-context=${percent}`, theme, 1440)
      await openBox(page)
      const rail = page.locator('[data-frame-region="rail"]:visible')
      const bars = [rail.locator('[data-slot="progress"]').first(), page.locator('[data-composer-track="context"]:visible [data-slot="progress"]').last()]
      const accent = await page.evaluate(() => {
        const probe = document.createElement('i'); probe.style.background = 'var(--hd-accent)'; document.body.append(probe)
        const color = getComputedStyle(probe).backgroundColor; probe.remove(); return color
      })
      return Promise.all(bars.map(async bar => ({
        tone: await bar.getAttribute('data-tone'),
        ...await bar.locator('[data-slot="progress-fill"]').evaluate((fill, blue) => ({
          share: Math.round(fill.getBoundingClientRect().width / fill.parentElement!.getBoundingClientRect().width * 100), accent: getComputedStyle(fill).backgroundColor === blue }), accent),
      })))
    }
    expect(await read(36)).toEqual([{ tone: 'brand', share: 36, accent: true }, { tone: 'brand', share: 36, accent: true }])
    expect(await read(75)).toEqual([{ tone: 'brand', share: 75, accent: true }, { tone: 'brand', share: 75, accent: true }])
    expect((await read(95)).map(bar => bar.tone)).toEqual(['danger', 'danger'])
    // The figure stands on the same line as the word it belongs to.
    const line = page.locator('[data-frame-region="rail"]:visible [data-slot="tool-section"]').filter({ has: page.locator('[data-slot="progress-mark"]') }).first()
    const middle = (text: string) => line.getByText(text, { exact: true }).last().evaluate(node => { const box = node.getBoundingClientRect(); return box.top + box.height / 2 })
    expect(Math.abs(await middle('Context') - await middle('95%'))).toBeLessThan(0.6)
    await expect(page.getByRole('button', { name: 'Usage', exact: true }).last()).toHaveAttribute('title', 'Context window 95% full — 190K of 200K tokens')
  })
}
