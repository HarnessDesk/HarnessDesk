import { expect, test } from '@playwright/test'

const preview = '/src/preview/project-entry.html'

test('the empty composer and both sidebar entries open one folder picker with keyboard access', async ({ page }) => {
  await page.goto(preview)
  const open = page.getByRole('button', { name: 'No folder', exact: true })
  await expect(open).toBeEnabled()
  await open.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: 'Choose folder…', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Open a project folder' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await page.getByRole('button', { name: 'More ways to start', exact: true }).click()
  const menuEntry = page.getByRole('menuitem', { name: 'Open folder…', exact: true })
  await menuEntry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Open a project folder' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Open a project folder', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Open a project folder' })).toBeVisible()
})

test('catalogue totals leave sidebar labels quiet', async ({ page }) => {
  await page.goto(preview)
  for (const label of ['Flows', 'Agents', 'Plugins']) {
    const row = page.getByRole('button', { name: label, exact: true }).locator('..')
    await expect(row.locator('[data-left-mark]')).toHaveCount(0)
  }
})

test('a finished Team stays under its project with blue news until opened or wrapped', async ({ page }) => {
  await page.goto(`${preview}?scene=finished`)
  const team = page.getByRole('button', { name: 'Room Finish checkout retry', exact: true })
  await expect(team).toBeVisible()
  const attention = team.locator('..').locator('[data-slot="sidebar-menu-state"]')
  await expect(attention).toHaveAccessibleName('New')
  await expect(attention.locator('[data-slot="dot"]')).toHaveAttribute('data-state','new')
  await expect(attention).toBeVisible()
  await expect(team.locator('xpath=ancestor::*[@data-project-root]')).toHaveAttribute('data-project-root', '/work/storefront')
  await team.locator('[data-left-fold-name]').click()
  await expect(attention).toHaveCount(0)
  await page.getByRole('button', { name: 'Wrap Team', exact: true }).click()
  await expect(team).toHaveCount(0)
})

test('a finished Team whose project is gone stays hidden', async ({ page }) => {
  await page.goto(`${preview}?scene=finished&gone`)
  await expect(page.getByRole('button', { name: 'Wrap Team', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Room Finish checkout retry', exact: true })).toHaveCount(0)
})

test('Most used earns its section from recorded starts', async ({ page }) => {
  await page.goto(`${preview}?scene=shapes`)
  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  // Quick choices lead into the complete, grouped catalogue; usage sections
  // are a contract of that catalogue rather than the initial spotlight.
  await expect(dialog.getByRole('button', { name: 'Write and review', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'All Flows', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Most used', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'More Flows', exact: true }).getByRole('button', { name: 'Write and review', exact: true })).toBeVisible()
  await page.evaluate(() => localStorage.setItem('hd-team-shape-starts', JSON.stringify({ comparison: 1 })))
  await page.reload()
  await dialog.getByRole('button', { name: 'All Flows', exact: true }).click()
  const most = page.getByRole('region', { name: 'Most used', exact: true })
  await expect(most.getByRole('button', { name: 'Side by side', exact: true })).toBeVisible()
  await expect(most.getByRole('button')).toHaveCount(1)
})

test('plugin panels scroll below a usable Projects list', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto(`${preview}?scene=plugin-panels`)
  const sidebar = page.locator('[data-left-column]')
  const projects = sidebar.locator('[data-region="sidebar-content"]')
  const panels = sidebar.getByRole('region', { name: 'Plugin panels' })
  for (const name of ['Build monitor · Running', 'Reports', 'Deployment']) {
    await expect(panels.getByRole('button', { name, exact: true })).toHaveAttribute('aria-expanded', 'false')
  }
  const header = panels.getByRole('button', { name: 'Build monitor · Running', exact: true })
  await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  expect((await panels.boundingBox())!.height).toBeLessThanOrEqual((await sidebar.boundingBox())!.height * 0.4 + 1)
  expect(await panels.evaluate(node => node.scrollHeight)).toBeGreaterThan((await panels.boundingBox())!.height)
  const conversations = projects.locator('[data-region="session-row"] [data-slot="sidebar-menu-button"]')
  await expect(conversations).toHaveCount(5)
  const lastRow = (await conversations.last().boundingBox())!
  const list = (await projects.boundingBox())!
  expect(lastRow.y + lastRow.height).toBeLessThanOrEqual(list.y + list.height)
  await expect(conversations.nth(0).locator('bdi')).toHaveText('Prepare the launch notes for the web app')
  await expect(conversations.nth(1).locator('bdi')).toHaveText('Prepare the launch notes for the desktop app')
  await expect(conversations.nth(2).locator('bdi')).toHaveCount(0)
  await header.click()
  await expect(panels.getByRole('button', { name: 'Deployment', exact: true })).toBeInViewport()
})

test('a plugin with a screen keeps out of the sidebar, and shows beside the conversation that used it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(`${preview}?scene=plugin-places`)
  const sidebar = page.locator('[data-left-column]')
  await expect(sidebar.locator('[aria-label="Apps"]')).toContainText('Clip Maker')
  await expect(sidebar.locator('[aria-label="Apps"]')).toContainText('42%')
  const panels = sidebar.getByRole('region', { name: 'Plugin panels' })
  await expect(panels.locator('button[aria-expanded]')).toHaveText(['Build Watch'])
  await panels.getByRole('button', { name: 'Build Watch', exact: true }).click()
  for (const title of ['Last build', 'Reports']) await expect(panels.getByText(title, { exact: true })).toBeVisible()
  // Opening it shows what is in it, even in the smallest window it opens in.
  await expect(panels.getByText('Passed', { exact: true })).toBeInViewport()
  // A plugin's own names are any length: the value starts after the name, not on it.
  const pair = await panels.locator('[data-slot="key-value-row"]', { hasText: 'Slowest test in the run' }).evaluate(row => {
    const [name, value] = [...row.children].map(node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() })
    return { nameEnds: name!.right, valueStarts: value!.left, valueWidth: value!.width }
  })
  expect(pair.nameEnds).toBeLessThan(pair.valueStarts)
  expect(pair.valueWidth).toBeGreaterThan(0)
  await expect(sidebar.getByText('Launch clip')).toHaveCount(0)
  const details = page.getByRole('complementary', { name: 'Details' })
  await expect(details.getByRole('button', { name: 'Open Clip Maker', exact: true })).toBeVisible()
  await expect(details.getByText('Rendering', { exact: true })).toBeVisible()
  await expect(details.getByText('Last build')).toHaveCount(0)
  // Its text stands on the card's edge, with the card's own title.
  const left = (text: string) => details.getByText(text, { exact: true }).evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); return Math.round(range.getBoundingClientRect().left) })
  for (const text of ['Three title cards, four seconds each.', 'Length', 'Rendering']) expect(await left(text), text).toBe(await left('Clip Maker'))
})

test('the sidebar footer stays in the window beside plugin panels and a notice', async ({ page }) => {
  await page.goto(`${preview}?scene=plugin-panels`)
  const sidebar = page.locator('[data-left-column]')
  const settings = sidebar.getByRole('button', { name: 'Settings', exact: true })
  const panels = sidebar.getByRole('region', { name: 'Plugin panels' })
  await expect(panels.getByRole('button').first()).toBeVisible()
  await panels.getByRole('button').first().click()
  for (const [height, notice] of [[840, 0], [840, 320], [640, 160]] as const) {
    await page.setViewportSize({ width: 1280, height })
    // A notice card sits over the account row and takes its height from the column.
    await settings.evaluate((node, px) => {
      const bar = node.closest('[data-slot="bar"]') as HTMLElement
      bar.style.marginTop = `${px}px`
    }, notice)
    const bottom = await settings.evaluate(node => node.getBoundingClientRect().bottom)
    expect(bottom, `Settings at ${height}px with ${notice}px of notice`).toBeLessThanOrEqual(height)
    expect((await panels.boundingBox())!.height, 'a panel header stays in reach').toBeGreaterThanOrEqual(24)
  }
})

test('New Team gives project and added Flows the first cards and names the legacy refusal', async ({ page }) => {
  await page.goto(`${preview}?scene=shapes&added-flows`)
  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  const cards = dialog.locator('[data-slot="flow-card"]')
  await expect(cards).toHaveCount(4)
  await expect(cards.nth(0)).toHaveAccessibleName('Old fix')
  await expect(cards.nth(1)).toHaveAccessibleName('Release checks')
  await expect(cards.nth(2)).toHaveAccessibleName('Just a Team')
  await cards.nth(0).click()
  await expect(dialog.getByText(/cannot start a new Team/)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Start Team', exact: true })).toBeDisabled()
})
