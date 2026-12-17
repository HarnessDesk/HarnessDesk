import { expect, test, type Page } from '@playwright/test'
import { installFramePreviewFixture } from './frame-preview-fixture'
import { FRAME } from '../../packages/ui/src/design/frame'

const toolWall = process.env.FRAME_TOOL_WALL_DIR ?? 'output/frame-wall/tool-bodies'

const resizePanel = async (page: Page, width: number) => {
  // The pane owns the border; its body is one pixel narrower than this size.
  const panel = page.locator('[data-frame-region="right"]')
  const current = (await panel.boundingBox())!.width
  const seam = (await page.getByRole('separator', { name: 'Resize the right panel' }).boundingBox())!
  await page.mouse.move(seam.x + seam.width / 2, seam.y + seam.height / 2)
  await page.mouse.down()
  await page.mouse.move(seam.x + seam.width / 2 + current - width, seam.y + seam.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(width)
  const border = await panel.evaluate(element => {
    const style = getComputedStyle(element)
    return parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
  })
  expect((await page.locator('[data-slot="work-tools"]').boundingBox())!.width).toBe(width - border)
}

for (const theme of ['light', 'dark'] as const) {
  for (const mode of ['file', 'preview', 'git', 'plugin'] as const) {
    test(`B7a ${mode} remains usable at 320, 400 and 640 in ${theme}`, async ({ page }) => {
      await installFramePreviewFixture(page)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.emulateMedia({ colorScheme: theme })
      const path = mode === 'file' ? '&frame-tool-path=%2Frepo%2FREADME.md' : mode === 'preview' ? '&frame-tool-path=%2Frepo%2Fpreview.html' : ''
      const query = mode === 'file' ? 'frame-wall=conversation&frame-editor-mode=panel' : `frame-wall=conversation&frame-tool=${mode}${path}`
      await page.goto(`/preview.html?${query}&theme=${theme}`)
      const panel = page.locator('[data-slot="work-tools"]')
      if (theme === 'dark') await expect(page.locator('body')).toHaveAttribute('data-hd-dark-theme', '')
      await expect(panel).toBeVisible()
      if (mode === 'file') {
        await expect(panel.getByRole('radio', { name: 'Preview', exact: true })).toBeChecked()
        await panel.getByRole('button', { name: 'Edit', exact: true }).click()
        await expect(panel.locator('.cm-content')).toContainText('Storefront')
      }
      // Opening a tool gives its body the room; the independent rail needs an explicit reveal.
      const railToggle = page.locator('[data-slot="top-bar"]').getByRole('button', { name: 'Toggle rail', exact: true })
      await expect(railToggle).toHaveAttribute('aria-pressed', 'false')
      await expect(page.locator('[data-frame-region="rail"]')).toBeHidden()
      for (const width of [320, 400, 640]) {
        await resizePanel(page, width)
        await expect(panel.locator('[data-slot="tool-pane-header"], [data-slot="card-header"]')).toHaveCount(0)
        expect(await panel.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false)
        if (mode === 'file') {
          const editor = panel.locator('.cm-content')
          await expect(editor).toHaveAttribute('contenteditable', 'true')
          await editor.fill(`Synthetic document draft ${width} · 長い記録`)
          const save = panel.getByRole('button', { name: 'Unsaved · Save ⌘S', exact: true })
          await expect(save).toBeEnabled()
          await page.locator('[data-work-tool="files"]').click()
          await expect(editor).toBeHidden()
          await page.locator('[data-work-tool="files"]').click()
          await expect(editor).toBeVisible()
          await expect(editor).toContainText(`Synthetic document draft ${width}`)
          await save.click()
          await expect(save).toHaveCount(0)
          await expect(editor).toContainText(`Synthetic document draft ${width}`)
        } else if (mode === 'preview') {
          const guest = panel.locator('iframe')
          await expect(guest).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-popups')
          await expect(guest.contentFrame().getByRole('heading', { name: 'Storefront preview' })).toBeVisible()
          const old = await guest.getAttribute('src')
          await panel.getByRole('radio', { name: 'Source', exact: true }).click()
          await expect(panel.locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
          await panel.getByRole('radio', { name: 'Preview', exact: true }).click()
          await expect.poll(() => guest.getAttribute('src')).not.toBe(old)
          await expect(guest.contentFrame().getByText('Synthetic checkout recovery · 長い記録')).toBeVisible()
          await expect(panel.getByRole('radio', { name: 'Source', exact: true })).toBeEnabled()
        } else if (mode === 'git') {
          const grid = panel.getByRole('grid', { name: 'Commits', exact: true })
          await expect(grid).toBeVisible()
          await expect(grid.getByRole('row')).not.toHaveCount(0)
          // In a split pane, less common verbs fold into the repository actions menu.
          const lastAction = panel.getByRole('button', { name: /^(Worktrees|More repository actions)/ })
          const worktrees = (await lastAction.boundingBox())!
          const branches = (await panel.getByRole('radiogroup', { name: 'Which branches' }).boundingBox())!
          expect(worktrees.y + worktrees.height, `all Git actions clear the search row at ${width}`).toBeLessThanOrEqual(branches.y)
          const search = panel.getByPlaceholder('Search', { exact: true })
          await search.fill('checkout')
          await expect(search).toHaveValue('checkout')
          await search.clear()
          if (width === 640) {
            const toggle = panel.getByRole('button', { name: 'Switch the refs rail', exact: true })
            await toggle.click()
            // The 640px pane has a 639px body, so refs use the portaled sheet.
            const refs = page.getByRole('dialog', { name: 'Switch the refs rail', exact: true })
            await expect(refs).toBeVisible()
            await expect(refs.getByRole('complementary', { name: 'Branches, remotes, tags and stashes' })).toBeVisible()
            await expect(refs.getByPlaceholder('Filter refs', { exact: true })).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(refs).toHaveCount(0)
            await expect(toggle).toBeFocused()
          }
        } else {
          const facts = panel.getByText('Synthetic work facts · 長い記録', { exact: true })
          await facts.scrollIntoViewIfNeeded()
          await expect(facts).toBeInViewport()
          const edge = await facts.evaluate(element => element.getBoundingClientRect().left - element.closest('[data-slot="work-tools"]')!.getBoundingClientRect().left)
          // The rail inset and the card's border precede the row edge prose shares.
          expect(edge, 'contributed prose stands on the card row edge').toBe(FRAME.panel.pad + 1 + FRAME.panel.cardPadX)
          await expect(panel.locator('[data-slot="tool-section"]')).not.toHaveCount(0)
        }
        await expect.poll(async () => page.locator('[data-slot="workbench-main"]').evaluate(main => {
          const edge = main.getBoundingClientRect()
          return [...main.querySelectorAll('[data-slot="composer-tools"] button')].every(button => {
            const box = button.getBoundingClientRect()
            return box.width === 0 || box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5
          })
        }), `${mode}: composer controls stay inside main at ${width}`).toBe(true)
        await page.screenshot({ path: `${toolWall}/${mode}-${width}-${theme}.png` })
      }
    })
  }
  test(`B7a activity labels and facts share the sheet inset and type hierarchy in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?frame-wall=conversation&surface=sheet&theme=${theme}`)
    const panel = page.locator('[data-frame-region="rail"]')
    await expect(panel).toBeVisible()
    const edges = await panel.evaluate(element => {
      // The label's words stand on the row edge with the facts; its chevron follows them.
      const fold = element.querySelector('[data-slot="tool-section"] [data-slot="tool-section-fold"]')!
      const label = fold.querySelector('[data-slot="text"]')!
      const fact = element.querySelector('[data-slot="summary-item"] dt')!
      return [label, fact, fold].map(node => node.getBoundingClientRect().left - element.getBoundingClientRect().left)
    })
    // One dock seam, the 4px outer gutter, then the standard row inset.
    const rowEdge = 1 + 4 + FRAME.panel.cardPadX
    const section = panel.locator('[data-slot="tool-section"]').first()
    await expect(section).toHaveCSS('border-top-width', '0px')
    const facts = panel.locator('[data-slot="summary-value"]').first()
    await expect(facts).toHaveCSS('font-size', '14px')
    await expect(facts).toHaveCSS('font-weight', '400')
    const label = panel.locator('[data-group-surface="tool"] [data-role="row"]').first()
    await expect(label).toHaveCSS('font-size', '13px')
    await expect(label).toHaveCSS('font-weight', '500')
    expect(await facts.evaluate(el => getComputedStyle(el).fontFamily)).toMatch(/^-apple-system/)
    expect(edges).toEqual([rowEdge, rowEdge, rowEdge - 8])
  })
  test(`B7a terminal carries its actual resource id and synthetic scrollback in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?frame-wall=conversation&frame-terminal=1&theme=${theme}`)
    const terminal = page.locator('[data-terminal-id]')
    await expect(terminal).toHaveCount(1)
    await expect(terminal).toHaveAttribute('data-terminal-id', /.+/)
    await expect(terminal.locator('.xterm')).toBeVisible()
    await expect.poll(() => terminal.innerText()).toContain('storefront')
  })
}

test('a hidden tool can regain keyboard focus and its shell survives closing the tab', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/preview.html?frame-wall=conversation&frame-tool=changes')
  const strip = page.getByRole('tablist', { name: 'Open tools' })
  const others = ['Terminal', 'Files', 'Browser', 'Simulator', 'Trajectory', 'Details']
  let shell = ''
  for (const name of others) {
    await page.getByRole('button', { name: 'Add tool', exact: true }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
    await expect(strip.getByRole('tab', { name, exact: true, selected: true })).toBeVisible()
    if (name === 'Terminal') shell = await page.getByRole('tablist', { name: 'Terminal shells' }).getByRole('tab', { selected: true }).innerText()
  }
  await page.getByRole('button', { name: 'More tabs' }).click()
  await page.getByRole('menuitem', { name: 'Trajectory', exact: true }).click()
  await expect(strip.getByRole('tab', { name: 'Trajectory', selected: true })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(strip.getByRole('tab', { name: 'Details', selected: true })).toBeFocused()
  for (let i = 0; i < others.length + 1; i++) await page.getByRole('button', { name: 'Close selected tab' }).click()
  await expect(page.locator('[data-slot="fixed-shell"]')).toHaveAttribute('data-right-open', 'false')
  await page.locator('[data-work-tool="terminal"]:visible').click()
  await expect(page.getByRole('tablist', { name: 'Terminal shells' }).getByRole('tab', { selected: true })).toHaveText(shell)
})

for (const surface of ['cards', 'sheet'] as const) {
  test(`system typography respects the ${surface} surface and round corners`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/preview.html?frame-wall=settings&frame-section=appearance&theme=light')
    const choose = async (control: string, answer: string) => {
      await page.locator(`button[title="${control}"]`).click()
      await page.getByRole('menuitemradio', { name: answer, exact: true }).click()
    }
    await choose('Typography theme', 'System')
    await choose('Surface', surface === 'cards' ? 'Cards' : 'Sheet')
    await choose('Corners', 'Round')
    await page.getByRole('navigation', { name: 'Settings navigation' }).getByRole('button', { name: 'Back' }).click()
    const section = page.locator('[data-frame-region="rail"]:visible [data-slot="tool-section"]').nth(1)
    await expect(section).toBeVisible()
    await expect(page.locator('body')).toHaveAttribute('data-hd-typography', 'system')
    await expect(page.locator('body')).toHaveAttribute('data-hd-corners', 'round')
    await expect(section).toHaveCSS('border-top-width', surface === 'cards' ? '1px' : '0px')
    await expect(section).toHaveCSS('border-top-left-radius', surface === 'cards' ? '12px' : '0px')
    const divider = await section.evaluate(el => getComputedStyle(el, '::before').borderTopWidth)
    expect(divider).toBe(surface === 'cards' ? '0px' : '1px')
  })
}
