import { expect, test } from '@playwright/test'

test('General gives secondary row actions and choices the same control box', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=settings&frame-section=general')
  const settings = page.locator('[data-page-destination="settings"]:visible')
  const actions = [
    settings.locator('button[title="Default runtime"]'),
    ...['Rename', 'Change…', 'Reset'].map(name => settings.getByRole('button', { name, exact: true })),
  ]
  const styles = await Promise.all(actions.map(action => action.evaluate(button => {
    const { backgroundColor, borderTopColor, borderTopWidth, borderRadius } = getComputedStyle(button)
    return { height: button.getBoundingClientRect().height, backgroundColor, borderTopColor, borderTopWidth, borderRadius }
  })))
  for (const style of styles.slice(1)) expect(style).toEqual(styles[0])
})

test('General reserves its default rows while the runtime reads them', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=settings&frame-section=general&frame-delayed-defaults')
  const settings = page.locator('[data-page-destination="settings"]:visible')
  const folders = settings.getByRole('heading', { name: 'Conversation folders' })
  await expect(settings.getByRole('status').filter({ hasText: 'Loading…' })).toBeVisible()
  for (const title of ['Default permission level', 'Default model', 'Default reasoning effort']) {
    await expect(settings.locator(`button[title="${title}"]`)).toBeDisabled()
  }
  await page.evaluate(() => document.fonts.ready)
  const before = (await folders.boundingBox())!
  await page.evaluate(() => window.dispatchEvent(new Event('preview:defaults-ready')))
  await expect(settings.locator('button[title="Default reasoning effort"]')).toBeVisible()
  await expect(settings.getByRole('status').filter({ hasText: 'Loading…' })).toHaveCount(0)
  expect(Math.abs((await folders.boundingBox())!.y - before.y)).toBeLessThanOrEqual(1)
})

test('Appearance stays clear when text size crosses the sidebar breakpoint', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto('/preview.html?frame-wall=settings&frame-section=appearance')
  const nav = page.getByRole('navigation', { name: 'Settings navigation' })
  await expect(nav.getByRole('searchbox')).toBeVisible()
  const textSize = page.locator('button[title="Text size"]')
  await textSize.click()
  await page.getByRole('menuitemradio', { name: '150%', exact: true }).click()
  await expect(textSize).toHaveText('150%')
  // Native zoom reports a smaller CSS viewport. The preview uses document zoom.
  await page.setViewportSize({ width: 853, height: 560 })
  await expect(page.locator('[data-slot="workbench-main"]')).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toHaveCount(0)
  await expect(textSize).toBeVisible()
  await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toBeVisible()
  await expect(nav.getByRole('searchbox')).toBeVisible()
})

test('a theme picture is less round than the card it sits in', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=settings&frame-section=appearance')
  const cards = page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio')
  await expect(cards).toHaveCount(3)
  for (const card of await cards.all()) {
    await expect(card).toHaveCSS('border-top-left-radius', '12px')
    await expect(card.locator('[data-slot="card"]')).toHaveCSS('border-top-left-radius', '6px')
  }
})

test('the keyboard opens Text size on the current value', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=settings&frame-section=appearance')
  const row = page.locator('[data-slot="row"]').filter({ hasText: 'Text size' })
  const trigger = row.getByRole('button', { name: 'Default', exact: true })
  await trigger.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitemradio', { checked: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitemradio', { name: '110%' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

test('a sibling Settings page starts at its heading', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 540 })
  await page.goto('/preview.html?frame-wall=settings&frame-section=appearance')
  const settings = page.locator('[data-page-destination="settings"]:visible')
  await expect(settings.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible()
  await settings.evaluate(element => { element.scrollTop = 250 })
  await expect.poll(() => settings.evaluate(element => element.scrollTop)).toBeGreaterThan(50)
  await page.getByRole('button', { name: 'General', exact: true }).click()
  await expect(settings.getByRole('heading', { name: 'General', exact: true })).toBeInViewport()
  await expect.poll(() => settings.evaluate(element => element.scrollTop)).toBe(0)
})

test('Escape returns to the filtered skill card and restores its focus', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=library')
  const search = page.getByRole('searchbox', { name: 'Search skills' })
  await search.fill('code-review')
  const card = page.locator('[data-slot="skill-card"]').filter({ hasText: /code.review/i })
  await expect(card).toBeVisible()
  await card.press('Enter')
  await expect(page.getByRole('heading', { name: 'code-review', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('code-review')
  await expect(card).toBeFocused()
})

test('dark sidebar selection is visibly stronger than hover', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=navigation&theme=dark')
  const nav = page.locator('[data-left-column]:visible')
  const selected = nav.getByRole('button', { name: 'Dashboard', exact: true })
  const hovered = nav.getByRole('button', { name: 'Customize', exact: true })
  await selected.click()
  await hovered.hover()
  const fills = await Promise.all([selected, hovered].map(button => button.evaluate(element => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--hd-sidebar-plate').trim()
    ctx.fillRect(0, 0, 1, 1)
    ctx.fillStyle = getComputedStyle(element).backgroundColor
    ctx.fillRect(0, 0, 1, 1)
    return ctx.getImageData(0, 0, 1, 1).data[0]!
  })))
  expect(fills[0]! - fills[1]!).toBeGreaterThanOrEqual(18)
})

test('the select primitive opens on its selected option from the keyboard', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=conversation&popup=select')
  const trigger = page.getByRole('combobox', { name: 'Frame Select', exact: true })
  await trigger.click()
  await page.getByRole('option', { name: /^Catalogue diagnostics/ }).click()
  await trigger.press('Enter')
  await expect(page.getByRole('option', { name: /^Catalogue diagnostics/, selected: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

test('installed-agent offers stand under their label in centered rows, each button naming its agent', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 850 })
  await page.goto('/preview.html?installed-agents&frames=installed-agents-offer&two-offers=1')
  const group = page.getByRole('group', { name: 'Installed on this Mac' })
  await expect(group.getByRole('button', { name: 'Add Delta' })).toBeVisible()
  await expect(group.getByRole('button', { name: 'Add Echo Workspace Agent' })).toBeVisible()
  const layout = await group.evaluate(element => {
    const parent = element.getBoundingClientRect()
    // The Dismiss beside the label belongs to the label's row.
    const offers = [...element.querySelectorAll('button')].filter(button => !button.getAttribute('aria-label')?.startsWith('Dismiss'))
    const parts = [element.firstElementChild!, ...offers].map(part => part.getBoundingClientRect())
    const rows = new Map<number, DOMRect[]>()
    for (const box of parts) {
      const matching = [...rows.keys()].find(top => Math.abs(top - box.top) < 10)
      const top = matching ?? box.top
      rows.set(top, [...(rows.get(top) ?? []), box])
    }
    return {
      rows: rows.size,
      centered: [...rows.values()].every(row =>
        Math.abs((row[0]!.left + row.at(-1)!.right) / 2 - (parent.left + parent.right) / 2) < 2),
      named: offers.every(button => `Add ${button.textContent!.trim()}` === button.getAttribute('aria-label')),
    }
  })
  expect(layout.rows).toBeGreaterThan(1)
  expect(layout.centered).toBe(true)
  expect(layout.named).toBe(true)
})
