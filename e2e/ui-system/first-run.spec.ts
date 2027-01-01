import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

// A separate fixture entry keeps the shared preview frame and its stores untouched.
const open = async (page: Page, theme: 'light' | 'dark', query = '', heading = 'Welcome to HarnessDesk', width = 1280) => {
  await page.route('**/preview.html?first-run*', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replace('/src/preview/main.tsx', '/src/preview/first-run.tsx') })
  })
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(`/preview.html?first-run${query}`)
  await expect(page.getByText(heading, { exact: true })).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

const welcome = (page: Page) => page.locator('[data-first-run="welcome"]')

test.describe('125% text', () => {
  test.use({ deviceScaleFactor: 1.25 })

  test('Home actions remain reachable with Details open', async ({ page }) => {
    // A 1320px window at 125% has a 1056px CSS viewport.
    await open(page, 'light', '', 'Welcome to HarnessDesk', 1056)
    const shell = page.locator('[data-slot="fixed-shell"]')
    const main = shell.locator('[data-frame-region="main"]')
    const rail = shell.getByRole('complementary', { name: 'Details', exact: true })
    await expect(rail).toBeVisible()
    const mainBox = (await main.boundingBox())!
    expect((await rail.boundingBox())!.x).toBeGreaterThanOrEqual(mainBox.x + mainBox.width - 1)
    const offers = welcome(page).locator('[aria-label="Runtimes"]').getByRole('button', { name: /^Add / })
    await expect(offers).toHaveCount(2)
    for (const offer of await offers.all()) await offer.click({ trial: true })
  })

  test('the welcome starts below the toolbar in a short window with the Browser open', async ({ page }) => {
    await open(page, 'dark', '&repo', 'Welcome to HarnessDesk', 1320)
    await page.evaluate(() => { document.documentElement.style.zoom = '1.25' })
    await page.setViewportSize({ width: 1320, height: 600 })
    const shell = page.locator('[data-slot="fixed-shell"]')
    const browser = shell.locator('[data-work-tool="browser"]')
    if (await browser.isVisible()) await browser.click()
    else {
      await shell.locator('[data-topbar="more"]').getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitemradio', { name: 'Browser', exact: true }).click()
    }
    await expect(shell.locator('[data-frame-region="right"]')).toBeVisible()
    const title = welcome(page).getByRole('heading', { name: 'Welcome to HarnessDesk' })
    const main = shell.locator('[data-frame-region="main"]')
    await expect.poll(async () => (await title.boundingBox())!.y - (await main.boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await welcome(page).getByRole('button', { name: 'Add Gamma', exact: true }).click({ trial: true })
  })
})

test('welcome chips and the New session menu keep their spacing when a folder is chosen', async ({ page }) => {
  await open(page, 'light', '&repo')
  const selected = welcome(page).locator('[data-slot="chip"]', { hasText: 'Selected' })
  const gap = await selected.evaluate(node => node.getBoundingClientRect().left - node.previousElementSibling!.getBoundingClientRect().right)
  expect(gap).toBeGreaterThan(0)
  const title = welcome(page).getByRole('heading')
  const runtimes = welcome(page).locator('[aria-label="Runtimes"]')
  const more = page.getByRole('button', { name: 'More ways to start', exact: true })
  const menu = page.locator('[data-slot="popover-popup"]').filter({ has: page.getByRole('menuitem', { name: /^New session/ }) })
  const menuBox = async () => {
    await more.click()
    // Measure the final popup position after its scale-in.
    await expect(menu).toHaveCSS('scale', 'none')
    return (await menu.boundingBox())!
  }
  const beforeMenu = await menuBox()
  await page.keyboard.press('Escape')
  const beforeTitle = (await title.boundingBox())!.y
  const beforeRows = (await runtimes.boundingBox())!.y
  await welcome(page).getByRole('button', { name: 'Choose folder…', exact: true }).click()
  await page.getByRole('button', { name: 'Open “storefront”', exact: true }).click()
  await expect(welcome(page)).toContainText('Working in storefront')
  expect((await title.boundingBox())!.y).toBeCloseTo(beforeTitle, 0)
  expect((await runtimes.boundingBox())!.y).toBeCloseTo(beforeRows, 0)
  const afterMenu = await menuBox()
  expect(afterMenu.x).toBeCloseTo(beforeMenu.x, 0)
  expect(afterMenu.width).toBeCloseTo(beforeMenu.width, 0)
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
    // The draft's runtime is marked on its name's line; no row carries a sentence for it.
    await expect(rows.locator('[data-slot="row"]', { hasText: 'Alpha' }).locator('[data-slot="chip"]', { hasText: 'Selected' })).toBeVisible()
    await expect(rows).not.toContainText('Runs your tasks')
    await expect(page.getByRole('group', { name: 'Installed on this Mac' })).toHaveCount(0)
    await welcome(page).getByRole('button', { name: 'Add Beta', exact: true }).click()
    await expect(welcome(page).getByRole('button', { name: 'Add Beta', exact: true })).toHaveCount(0)
    // Whoever adds a runtime wants it: it is the one selected, until the person chooses another.
    await expect(rows.locator('[data-slot="row"]', { hasText: 'Beta' }).locator('[data-slot="chip"]', { hasText: 'Selected' })).toBeVisible()
    await expect(welcome(page).getByRole('button', { name: 'Use Beta', exact: true })).toHaveCount(0)
    await welcome(page).getByRole('button', { name: 'Use Alpha', exact: true }).click()
    await welcome(page).getByRole('button', { name: 'Add Gamma', exact: true }).click()
    await expect(welcome(page).getByRole('button', { name: /^Add (Beta|Gamma)$/ })).toHaveCount(0)
    // The runtime chooser carries its question in its title; folded, the title also names the runtime.
    const chooser = page.getByRole('button').and(page.getByTitle(/Which runtime starts this conversation$/))
    await expect(chooser).toHaveAccessibleName(/^Alpha/)
    await welcome(page).getByRole('button', { name: 'Use Beta', exact: true }).click()
    await expect(chooser).toHaveAccessibleName(/^Beta/)
    await expect(welcome(page).locator('[data-slot="row"]', { hasText: 'Beta' }).locator('[data-slot="chip"]', { hasText: 'Selected' })).toBeVisible()
    await chooser.click()
    await expect(page.getByRole('menuitemradio', { name: /Gamma/ })).toBeVisible()
  })

  test(`a ready desk leads with the folder and keeps all installed offers discoverable in ${theme}`, async ({ page }, testInfo) => {
    await open(page, theme)
    await page.setViewportSize({ width: 1024, height: 672 })
    const choose = welcome(page).getByRole('button', { name: 'Choose folder…', exact: true })
    await expect(choose).toHaveAttribute('data-variant', 'default')
    const list = welcome(page).locator('[aria-label="Runtimes"]')
    expect((await choose.boundingBox())!.y).toBeLessThan((await list.boundingBox())!.y)
    await expect(welcome(page).getByRole('button', { name: /^Add (Beta|Gamma|Delta|Epsilon)$/ })).toHaveCount(2)
    await expect(list).toContainText('2 more installed on this Mac')
    // The examples stand above the list, so in a short window its last row is reached by scrolling.
    await list.getByText('Delta, Epsilon', { exact: true }).scrollIntoViewIfNeeded()
    await expect(list.getByText('Delta, Epsilon', { exact: true })).toBeInViewport()
    await expect(list.getByText('Not added', { exact: true })).toHaveCount(2)
    const gamma = list.locator('[data-slot="row"]').filter({ has: page.getByRole('button', { name: 'Add Gamma', exact: true }) })
    await expect(gamma.getByText('Gamma Classic', { exact: true })).toBeInViewport()
    expect(await gamma.locator('[data-slot="inline-parts"]').evaluate(words => words.scrollWidth <= words.clientWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('installed-agents.png') })
    const show = list.getByRole('button', { name: 'Show more installed runtimes' })
    await show.press('Enter')
    const menu = page.getByRole('menu')
    await expect(menu.getByText('Add to check whether a runtime is ready.')).toBeInViewport()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Add Delta' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Add Epsilon' })).toBeFocused()
    await expect(menu.getByRole('menuitem', { name: 'Add Epsilon' })).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('installed-agents-menu.png') })
    await page.keyboard.press('Enter')
    await expect(list.getByText('Epsilon', { exact: true })).toBeVisible()
    await expect(list.locator('[data-slot="row"]', { hasText: 'Epsilon' }).locator('[data-slot="chip"]', { hasText: 'Selected' })).toBeVisible()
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
    const folderName = 'storefront-international-checkout'
    await open(page, theme, '&repo&long-folder')
    await welcome(page).getByRole('button', { name: 'Choose folder…', exact: true }).click()
    await page.getByRole('dialog', { name: 'Choose a project folder' }).getByRole('button', { name: `Open “${folderName}”`, exact: true }).click()
    // At this width the toolbar is short of room and the work-in track has to give some back.
    await page.setViewportSize({ width: 900, height: 900 })
    await page.getByRole('button', { name: 'Toggle rail', exact: true }).click()
    const place = page.locator('[data-composer-track="work-in"] button').filter({ hasText: 'New worktree' })
    await expect(welcome(page)).toContainText('Changes go to a separate copy, a new worktree, until you merge them.')
    await expect(place).toHaveAttribute('title', /^Starts in a fresh worktree.*each session gets its own\. To work in the folder itself, choose Local\.$/)
    const word = place.getByText('New worktree', { exact: true })
    const clippedBy = await word.evaluate(node => {
      const text = document.createRange()
      text.selectNodeContents(node)
      return text.getBoundingClientRect().right - node.getBoundingClientRect().right
    })
    // Integer scrollWidth and clientWidth can agree while the final glyph
    // still crosses the clip edge and Chromium substitutes an ellipsis.
    expect(clippedBy).toBeLessThanOrEqual(1 / 64)
    // Measure the truncating label directly. The trigger now reserves even
    // padding, so its outer width can grow while the name still yields.
    const folder = page.locator('[data-composer-track="work-in"] button').filter({ hasText: folderName })
    const name = folder.locator('[data-composer-folder-name]')
    expect(await name.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true)
    expect(await folder.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  })

  test(`a desk that has worked opens drafts on the plain pane in ${theme}`, async ({ page }) => {
    await open(page, theme, '&worked', 'What should we build?')
    await expect(welcome(page)).toHaveCount(0)
    await expect(page.getByRole('group', { name: 'Installed on this Mac' })).toContainText('Beta')
  })

  test(`adding an installed runtime from the draft selects it and keeps the typed text in ${theme}`, async ({ page }) => {
    await open(page, theme, '&worked', 'What should we build?', 1024)
    const chooser = page.getByRole('button').and(page.getByTitle(/Which runtime starts this conversation$/))
    await expect(chooser).toHaveAccessibleName(/^Alpha/)
    await page.locator('[data-slot="composer-text"]').fill('Review the checkout flow.')
    await page.getByRole('group', { name: 'Installed on this Mac' }).getByRole('button', { name: 'Add Beta', exact: true }).click()
    await expect(chooser).toHaveAccessibleName(/^Beta/)
    await expect(page.locator('[data-slot="composer-text"]')).toHaveValue('Review the checkout flow.')
  })

  test(`a Mac with no runtime installed leads with the one that needs nothing installed in ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text } } })
    })
    await open(page, theme, '&clean')
    const rows = welcome(page).locator('[aria-label="Runtimes"] [data-slot="row"]')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('Nothing to install')
    await expect(rows.first().getByRole('button', { name: 'Add Beta', exact: true })).toHaveAttribute('data-variant', 'default')
    // One not installed is said once, in the neutral tone; the red word is for one that is there and fails.
    await expect(rows.last().locator('[data-slot="chip"][data-state="missing"]')).toHaveText('Not installed')
    await expect(page.locator('[data-slot="composer-tools"] [data-slot="chip"][data-state="missing"]')).toHaveText('Not installed')
    await expect(page.getByText('Not working')).toHaveCount(0)
    await expect(page.locator('[data-slot="composer-notice"], [data-slot="notice-strip"]')).toHaveCount(0)
    await expect(page.getByText('brew install alpha-cli', { exact: true })).toHaveCount(1)
    await expect(rows.last()).not.toContainText('`')
    for (const command of ['brew install alpha-cli', 'npm i -g @example/alpha']) {
      const code = rows.last().getByText(command, { exact: true })
      const copy = rows.last().getByRole('button', { name: `Copy ${command}`, exact: true })
      // A command and its Copy share a line, wherever the sentence wraps.
      const [words, button] = [(await code.boundingBox())!, (await copy.boundingBox())!]
      expect(Math.abs(words.y + words.height / 2 - (button.y + button.height / 2))).toBeLessThanOrEqual(2)
      await copy.click()
      await expect(page.locator('html')).toHaveAttribute('data-copied', command)
    }
    await page.screenshot({ path: testInfo.outputPath('nothing-installed.png') })
    await rows.first().getByRole('button', { name: 'Add Beta', exact: true }).click()
    // It keeps the place it was pressed in, and takes the draft.
    await expect(rows.first()).toContainText('Beta')
    await expect(rows.first().locator('[data-slot="chip"]', { hasText: 'Selected' })).toBeVisible()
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
