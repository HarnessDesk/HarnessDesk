import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

// A separate fixture entry keeps the shared preview frame and its stores untouched.
const open = async (page: Page, theme: 'light' | 'dark', query = '', heading = 'Welcome to HarnessDesk') => {
  await page.route('**/preview.html?first-run*', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replace('/src/preview/main.tsx', '/src/preview/first-run.tsx') })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(`/preview.html?first-run${query}`)
  await expect(page.getByText(heading, { exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const welcome = (page: Page) => page.locator('[data-first-run="welcome"]')

test('adding a registry runtime from the account menu replaces its welcome offer in place', async ({ page }) => {
  await open(page, 'light', '&registry')
  const card = welcome(page)
  const add = card.getByRole('button', { name: 'Add Beta', exact: true })
  await expect(add).toBeVisible()
  await page.locator('[title^="New sessions run as"]').click()
  await page.locator('[data-menu-account-name]').hover()
  await page.getByText('Add an account…', { exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /Beta Agent/ }).click()
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(card.getByRole('button', { name: 'Use Beta Agent' })).toBeVisible()
  await expect(add).toHaveCount(0)
  const rows = card.locator('[aria-label="Runtimes"] [data-slot="row"]')
  await expect(rows.nth(1)).toContainText('Beta Agent')
  await expect(rows.nth(2)).toContainText('Gamma')
})

for (const theme of ['light', 'dark'] as const) {
  test(`first-run preview frame in ${theme}`, async ({ page }) => {
    await open(page, theme)
    if (process.env.FIRST_RUN_FRAMES_DIR) {
      if (process.env.FIRST_RUN_FRAME_PREFIX !== 'before') await expect(page.getByRole('button', { name: 'Add Beta', exact: true })).toBeVisible()
      await page.screenshot({ path: path.join(process.env.FIRST_RUN_FRAMES_DIR, `${process.env.FIRST_RUN_FRAME_PREFIX ?? 'after'}-${theme}.png`) })
      await page.setViewportSize({ width: 1600, height: 900 })
      await page.screenshot({ path: path.join(process.env.FIRST_RUN_FRAMES_DIR, `${process.env.FIRST_RUN_FRAME_PREFIX ?? 'after'}-1600-${theme}.png`) })
    }
  })

  test(`installed runtimes are rows of the welcome, added in one click, in ${theme}`, async ({ page }) => {
    await open(page, theme)
    const rows = welcome(page).locator('[aria-label="Runtimes"]')
    await expect(rows).toContainText('Alpha')
    await expect(rows).toContainText('Runs your tasks.')
    await expect(page.getByRole('group', { name: 'Installed on this Mac' })).toHaveCount(0)
    await welcome(page).getByRole('button', { name: 'Add Beta', exact: true }).click()
    await expect(welcome(page).getByRole('button', { name: 'Add Beta', exact: true })).toHaveCount(0)
    await expect(welcome(page).getByRole('button', { name: 'Use Beta', exact: true })).toBeVisible()
    await welcome(page).getByRole('button', { name: 'Add Gamma', exact: true }).click()
    await expect(welcome(page).getByRole('button', { name: /^Add (Beta|Gamma)$/ })).toHaveCount(0)
    // The runtime chooser carries its question in its title; folded, the title also names the runtime.
    const chooser = page.getByRole('button').and(page.getByTitle(/Which runtime starts this conversation$/))
    await expect(chooser).toHaveAccessibleName(/^Alpha/)
    await welcome(page).getByRole('button', { name: 'Use Beta', exact: true }).click()
    await expect(chooser).toHaveAccessibleName(/^Beta/)
    await expect(welcome(page)).toContainText('Runs your tasks.')
    await chooser.click()
    await expect(page.getByRole('menuitemradio', { name: /Gamma/ })).toBeVisible()
  })

  test(`a ready desk leads with the folder and folds all but two offers in ${theme}`, async ({ page }) => {
    await open(page, theme)
    const choose = welcome(page).getByRole('button', { name: 'Choose folder…', exact: true })
    await expect(choose).toHaveAttribute('data-variant', 'default')
    const list = welcome(page).locator('[aria-label="Runtimes"]')
    expect((await choose.boundingBox())!.y).toBeLessThan((await list.boundingBox())!.y)
    await expect(welcome(page).getByRole('button', { name: /^Add (Beta|Gamma|Delta|Epsilon)$/ })).toHaveCount(2)
    await expect(list).toContainText('2 more installed on this Mac')
    await list.getByRole('button', { name: 'Show', exact: true }).click()
    await expect(welcome(page).getByRole('button', { name: /^Add (Beta|Gamma|Delta|Epsilon)$/ })).toHaveCount(4)
  })

  test(`an example fills the composer without sending, and the folder is one click in ${theme}`, async ({ page }) => {
    await open(page, theme)
    const text = page.locator('[data-slot="composer-text"]')
    await welcome(page).getByRole('button', { name: 'Find and fix a failing test', exact: true }).click()
    await expect(text).toHaveValue('Find and fix a failing test')
    await expect(text).toBeFocused()
    await expect(page.locator('html')).not.toHaveAttribute('data-sent-text', /./)
    await welcome(page).getByRole('button', { name: 'Choose folder…', exact: true }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a project folder' })
    await picker.getByRole('button', { name: 'Open “storefront”', exact: true }).click()
    await expect(welcome(page)).toContainText('Working in storefront')
    await expect(text).toHaveValue('Find and fix a failing test')
  })

  test(`the new-worktree default keeps its words when the toolbar is crowded in ${theme}`, async ({ page }) => {
    await open(page, theme, '&repo')
    await welcome(page).getByRole('button', { name: 'Choose folder…', exact: true }).click()
    await page.getByRole('dialog', { name: 'Choose a project folder' }).getByRole('button', { name: 'Open “storefront”', exact: true }).click()
    // At this width the toolbar is short of room and the work-in track has to give some back.
    await page.setViewportSize({ width: 900, height: 900 })
    const place = page.locator('[data-composer-track="work-in"] button').filter({ hasText: 'New worktree' })
    await expect(place).toHaveAttribute('title', /^Starts in a fresh worktree.*each session gets its own\. To work in the folder itself, choose Local\.$/)
    const clipped = (locator: typeof place) => locator.evaluate(button => [...button.querySelectorAll<HTMLElement>('[data-slot="text"]')].some(word => word.scrollWidth > word.clientWidth) || button.scrollWidth > button.clientWidth)
    expect(await clipped(place)).toBe(false)
    // The folder's name is the one that yields, as the toolbar's fold steps count it.
    const folder = page.locator('[data-composer-track="work-in"] button').filter({ hasText: 'storefront' })
    expect((await folder.boundingBox())!.width).toBeLessThan(80)
    expect(await clipped(folder)).toBe(true)
  })

  test(`a desk that has worked opens drafts on the plain pane in ${theme}`, async ({ page }) => {
    await open(page, theme, '&worked', 'What should we build?')
    await expect(welcome(page)).toHaveCount(0)
    await expect(page.getByRole('group', { name: 'Installed on this Mac' })).toContainText('Beta')
  })

  test(`nothing installed leaves no offer in ${theme}`, async ({ page }) => {
    await open(page, theme, '&none')
    await expect(welcome(page).getByRole('button', { name: /^Add (Beta|Gamma)$/ })).toHaveCount(0)
  })
}

for (const theme of ['light', 'dark'] as const) for (const width of [1280, 1600]) {
  test(`folderless drafts send and choose a folder without a height jump at ${width}px in ${theme}`, async ({ page }) => {
    await open(page, theme)
    await page.setViewportSize({ width, height: 900 })
    const text = page.locator('[data-slot="composer-text"]')
    const composer = page.locator('[data-slot="composer"]')
    const send = page.locator('[data-slot="composer-send"]')
    const folder = page.getByRole('button', { name: 'No folder', exact: true })
    await expect(text).toBeEnabled()
    await expect(text).toBeFocused()
    await expect(folder).toBeVisible()
    await expect(page.getByText('No sessions yet.', { exact: true })).toHaveCount(0)
    await expect(page.locator('[data-left-projects-head]')).toBeVisible()
    await expect(page.getByText(/CLI|editor extension|history comes from/)).toHaveCount(0)
    await text.fill('Build the checkout task')
    await expect(send).toBeEnabled()
    const before = (await composer.boundingBox())!.height
    const centers = await page.locator('[data-slot="composer-tools"] [data-composer-track] button').evaluateAll(nodes => nodes.flatMap(node => {
      const box = node.getBoundingClientRect()
      return box.height ? [box.y + box.height / 2] : []
    }))
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1)
    await send.click()
    const picker = page.getByRole('dialog', { name: 'Choose a project folder' })
    await expect(picker).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('data-sent-folder', '')
    await expect(page.locator('html')).toHaveAttribute('data-sent-text', 'Build the checkout task')
    await expect(text).toHaveValue('')
    await text.fill('Build the checkout task')
    await folder.click()
    await page.getByRole('menuitem', { name: 'Choose folder…', exact: true }).click()
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(text).toHaveValue('Build the checkout task')
    await folder.click()
    await page.getByRole('menuitem', { name: 'Choose folder…', exact: true }).click()
    await picker.getByRole('button', { name: 'Open “storefront”', exact: true }).click()
    await send.click()
    await expect(page.locator('html')).toHaveAttribute('data-sent-folder', '/work/storefront')
    await expect(page.locator('html')).toHaveAttribute('data-sent-text', 'Build the checkout task')
    await expect(text).toHaveValue('')
    await expect(page.getByRole('button', { name: 'storefront', exact: true }).and(page.getByTitle('/work/storefront', { exact: true }))).toBeVisible()
    expect((await composer.boundingBox())!.height).toBe(before)
    const chosenCenters = await page.locator('[data-slot="composer-tools"] [data-composer-track] button').evaluateAll(nodes => nodes.flatMap(node => {
      const box = node.getBoundingClientRect()
      return box.height ? [box.y + box.height / 2] : []
    }))
    expect(Math.max(...chosenCenters) - Math.min(...chosenCenters)).toBeLessThanOrEqual(1)
    await expect(page.getByText('No sessions yet.', { exact: true })).toHaveCount(0)
    await expect(page.getByText('No conversations yet — ⌘N starts one here.', { exact: true })).toBeVisible()
    await expect(page.locator('[data-left-projects-head] [data-left-group-text]')).toHaveText('Projects')
    await expect(page.locator('[data-left-projects-head] [data-left-group-text]')).toBeVisible()
    // A folder is named by its last part, said whole, with the whole path as
    // the row's title: never a path cut in its middle.
    const folderRow = page.locator('[aria-label="Workspace facts"] [data-slot="summary-item"]')
      .filter({ has: page.locator('dt', { hasText: /^Folder$/ }) })
    const folderFact = folderRow.locator('[data-slot="summary-value"]')
    await expect(folderFact).toBeVisible()
    await expect(folderFact).toHaveText('storefront')
    await expect(folderRow).toHaveAttribute('title', '/work/storefront')
    await expect(folderRow.locator('[data-slot="middle-truncate"]')).toHaveCount(0)
    expect(await folderFact.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await expect(page.getByText('Permission level not reported for this draft.', { exact: true })).toHaveCount(0)
    if (process.env.FIRST_RUN_FRAMES_DIR) await page.screenshot({ path: path.join(process.env.FIRST_RUN_FRAMES_DIR, `chosen-${width}-${theme}.png`) })
  })
}
