import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) {
  test(`long check commands remain fully readable at narrow width in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 412, height: 1000 })
    await page.goto('/preview.html?compact-panels')
    await page.evaluate(() => document.fonts.ready)
    const frame = page.locator('[data-frame-id="project-checks-long-command"]')
    const command = frame.locator('[data-slot="code-text"]').nth(1)
    await expect(command).toContainText('--reporter verbose')
    const reading = await command.evaluate(node => {
      const subtitle = node.parentElement!
      const box = subtitle.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = [...range.getClientRects()]
      return {
        whiteSpace: getComputedStyle(subtitle).whiteSpace,
        size: getComputedStyle(node).fontSize,
        lines: new Set(rects.map(rect => rect.top)).size,
        contained: rects.every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.bottom <= box.bottom + 1),
      }
    })
    expect(reading.whiteSpace).toBe('normal')
    expect(reading.size).toBe('12px')
    expect(reading.lines).toBeGreaterThan(1)
    expect(reading.contained).toBe(true)
    await expect(frame.locator('[data-slot="list-row-trail"]')).toHaveText(['Approved', 'Changed', 'Not approved', 'Not offered'])
  })

  test(`unbroken attachment refusal tokens wrap inside their row in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 412, height: 1000 })
    await page.goto('/preview.html?compact-panels')
    await page.evaluate(() => document.fonts.ready)
    const frame = page.locator('[data-frame-id="panel-seat-attachments"]')
    const reason = frame.locator('[data-role="meta"]').filter({ hasText: 'Refused attachment:' })
    await expect(reason).toContainText('narrow_inspector.')
    const reading = await reason.evaluate(node => {
      const row = node.closest('[data-slot="inspector-row"]')!
      const box = node.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = [...range.getClientRects()]
      return {
        overflowWrap: getComputedStyle(node).overflowWrap,
        contained: rects.every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.bottom <= box.bottom + 1),
        rowFits: row.scrollWidth <= row.clientWidth,
      }
    })
    expect(reading.overflowWrap).toBe('anywhere')
    expect(reading.contained).toBe(true)
    expect(reading.rowFits).toBe(true)
  })

  test(`compact inspectors keep their faces and readings centred in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 412, height: 1000 })
    await page.goto('/preview.html?compact-panels')
    await page.evaluate(() => document.fonts.ready)
    const agents = page.locator('[data-frame-id="panel-agents"]')
    await expect(agents.locator('[data-slot="inspector-row"]')).toHaveCount(3)
    const prompts = agents.locator('[data-role="meta"]').filter({ hasText: 'Review the shared check declarations' })
    await expect(prompts).toHaveCount(3)
    for (const prompt of await prompts.all()) {
      const reading = await prompt.evaluate(node => ({
        clamp: getComputedStyle(node).webkitLineClamp,
        height: node.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(node).lineHeight),
        full: node.textContent?.length ?? 0,
        tooltip: node.closest('[data-slot="inspector-row"]')?.getAttribute('title'),
      }))
      expect(reading.clamp).toBe('2')
      expect(reading.height).toBeLessThanOrEqual(reading.lineHeight * 2)
      expect(reading.full).toBeGreaterThan(1500)
      expect(reading.tooltip).toContain(await prompt.textContent())
    }
    const panels = ['panel-activity', 'panel-agents', 'panel-trajectory', 'panel-changes', 'panel-background-tasks', 'panel-seat-attachments']
    for (const id of panels) {
      const frame = page.locator(`[data-frame-id="${id}"]`)
      // Turn changes now use collapsible patch headings rather than PanelRow.
      const patch = id === 'panel-changes'
      const rows = frame.locator(patch ? '[data-slot="patch-header"]' : '[data-slot="inspector-row"]')
      if (patch) await expect(rows).toHaveCount(2)
      const readings = await rows.evaluateAll(rows => rows.map(row => {
        const patch = row.getAttribute('data-slot') === 'patch-header'
        const box = row.getBoundingClientRect()
        const style = getComputedStyle(row)
        const mark = row.querySelector('[data-slot="inspector-row-mark"]')
        const title = row.querySelector(patch ? 'button[aria-expanded]' : '[data-role="row"]')
        // A face, and the readings beside it, centre on the line they head:
        // the row itself, or, where the prompt runs beneath (a sub-agent),
        // the heading line above it.
        const heading = mark?.parentElement && mark.parentElement !== row ? mark.parentElement : row
        const below = heading !== row
        const trailing = heading.lastElementChild
        const middle = (node: Element) => { const rect = node.getBoundingClientRect(); return rect.y + rect.height / 2 }
        // A sentence that wraps (a trajectory message) tops the row instead,
        // and its glyph and readings centre on the sentence's first line.
        const firstLine = style.alignItems === 'flex-start' && !!title && title.getClientRects().length > 0
        const lineMiddle = firstLine ? title!.getBoundingClientRect().top + parseFloat(getComputedStyle(title!).lineHeight) / 2 : null
        const anchor = (node: Element) => lineMiddle ?? middle(node)
        return {
          align: style.alignItems, firstLine, inset: parseFloat(style.paddingLeft), height: box.height,
          minimum: title?.parentElement?.querySelector('[data-role=meta]') ? 40 : 32,
          markSize: mark?.getBoundingClientRect().width,
          face: !!mark?.querySelector('[data-shape="face"]'),
          tileRadius: mark?.querySelector('[data-slot="icon-tile"]') ? getComputedStyle(mark.querySelector('[data-slot="icon-tile"]')!).borderRadius : undefined,
          markRadius: mark ? getComputedStyle(mark).borderRadius : undefined,
          nameSize: title ? getComputedStyle(title).fontSize : null,
          nameWeight: title ? getComputedStyle(title).fontWeight : null,
          markOffset: mark ? Math.abs(middle(mark) - anchor(heading)) : 0,
          trailingOffset: trailing && trailing !== title?.parentElement ? Math.abs(middle(trailing) - anchor(heading)) : 0,
          below,
          // Beneath the heading means wholly beneath it, never beside the face.
          askBelow: !below || [...heading.parentElement!.children].filter(node => node !== heading).every(node => node.getBoundingClientRect().top >= heading.getBoundingClientRect().bottom - 0.5),
        }
      }))
      expect(readings.length, id).toBeGreaterThan(0)
      for (const row of readings) {
        // Only wrapping sentences top their row: the trajectory's messages, and a background task's name, which
        // wraps whole rather than being cut (its face still centres on the first line, below). Every other row centres.
        expect(row.align, id).toBe(row.firstLine && (id === 'panel-trajectory' || id === 'panel-background-tasks') ? 'flex-start' : 'center')
        expect(row.inset, id).toBe(12)
        expect(row.height, id).toBeGreaterThanOrEqual(row.minimum)
        if (row.markSize !== undefined) {
          expect(row.markSize, id).toBe(24)
          expect(row.markRadius, id).toBe(row.face ? '9999px' : '6px')
          if (row.tileRadius !== undefined) expect(row.tileRadius, id).toBe(row.face ? '9999px' : '6px')
        }
        expect(row.nameSize, id).toBe(patch ? '12px' : '13px')
        expect(row.nameWeight, id).toBe('400')
        expect(row.markOffset, id).toBeLessThanOrEqual(1)
        expect(row.trailingOffset, id).toBeLessThanOrEqual(1)
        expect(row.askBelow, id).toBe(true)
      }
      // Sub-agents put their prompt beneath the heading; every other inspector keeps its row whole.
      expect(readings.every(row => row.below === (id === 'panel-agents')), id).toBe(true)
    }
    const bare = page.locator('[data-frame-id=panel-seat-attachments] [data-slot=inspector-row]').first()
    expect(await bare.evaluate(row => row.getBoundingClientRect().height)).toBe(32)
    const checks = page.locator('[data-frame-id="project-checks"] [data-slot="list-row"]')
    await expect(checks).toHaveCount(4)
    expect(await checks.locator('[data-slot="list-row-trail"]').allTextContents()).toEqual(['Approved', 'Changed', 'Not approved', 'Not offered'])
    const triggers = page.locator('[data-frame-id="project-triggers"]')
    // Six forge and schedule triggers, the armed mention trigger that still observes, and the armed request trigger.
    await expect(triggers.locator('[role="switch"]')).toHaveCount(8)
    await expect(triggers.getByRole('switch', { name: 'Arm ask-dex' })).toBeChecked()
    await expect(triggers.getByRole('switch', { name: 'Arm ask-desk' })).toBeChecked()
    for (const title of await triggers.locator('[data-slot="list-row-title"]').all()) {
      const reading = await title.evaluate(node => {
        const box = node.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(node)
        return {
          whiteSpace: getComputedStyle(node).whiteSpace,
          contained: [...range.getClientRects()].every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.bottom <= box.bottom + 1),
        }
      })
      expect(reading.whiteSpace).toBe('normal')
      expect(reading.contained).toBe(true)
    }
    await expect(triggers.locator('[data-slot="chip"]')).toHaveText(['Changed', 'Refused', 'Paused', 'Observing'])
    for (const [id, state, tone, review] of [
      ['changed-review', 'Changed', 'warning', true],
      ['refused-review', 'Refused', 'danger', true],
      ['paused-sweep', 'Paused', 'info', false],
      ['ask-dex', 'Observing', 'info', false],
    ] as const) {
      const row = triggers.locator('[data-slot="list-row"]').filter({ has: page.getByRole('switch', { name: `Arm ${id}`, exact: true }) })
      await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'true')
      await expect(row.locator('[data-slot="chip"]')).toHaveText(state)
      await expect(row.locator('[data-slot="chip"]')).toHaveAttribute('data-tone', tone)
      await expect(row.getByRole('button', { name: 'Review', exact: true })).toHaveCount(review ? 1 : 0)
    }
    for (const id of ['review-pr', 'triage-issue', 'nightly-sweep']) {
      const row = triggers.locator('[data-slot="list-row"]').filter({ has: page.getByRole('switch', { name: `Arm ${id}`, exact: true }) })
      await expect(row.locator('[data-slot="chip"]')).toHaveCount(0)
    }
    await expect(triggers.locator('[data-slot="list-row-subtitle"]').filter({ hasText: 'triage-issue' })).toContainText('triage-issue · once at a time · Out of budget for today.')
    const observing = triggers.locator('[data-slot="list-row"]').filter({ has: page.getByRole('switch', { name: 'Arm ask-dex', exact: true }) })
    await expect(observing.getByRole('button', { name: 'Switch to act', exact: true })).toHaveCount(1)
    await expect(triggers.getByRole('button', { name: 'History', exact: true })).toHaveCount(8)
    const emptyCells = page.locator('[data-frame-id="plugin-panel-table"] tbody td').filter({ hasText: '—' })
    await expect(emptyCells).toHaveCount(3)
  })
}
