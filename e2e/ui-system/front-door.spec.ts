import { expect, test, type Page } from '@playwright/test'

/**
 * The front door, mounted from the real preview harness through the same
 * New Team dialog. Fill its task, choose a Flow, then Start Team; keyboard and
 * pointer both reach it. `FrontDoor.test.tsx` and `store.front-door.test.ts` own the
 * interaction logic itself; this is the one thing jsdom cannot answer: what
 * a real browser lays out and focuses, at desktop and narrow widths, in
 * light and dark.
 */

const openFrontDoor = async (page: Page): Promise<void> => {
  await page.goto('/preview.html?team-start=picker')
  await expect(page.getByRole('dialog', { name: 'New Team', exact: true })).toBeVisible()
}

const openBrokenFixture = async (page: Page): Promise<void> => {
  await page.goto('/preview.html')
  const dialogSelect = page.locator('select', { has: page.locator('option', { hasText: 'new session' }) }).first()
  await dialogSelect.selectOption('new session')
  await page.getByRole('radio', { name: 'Team' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
}

test('a chosen Flow shows its seats in the same task dialog before Start Team', async ({ page }) => {
  await openFrontDoor(page)

  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  const original = await dialog.elementHandle()
  const task = page.getByLabel('What should they do?')
  await expect(task).toBeVisible()
  await expect(page.getByRole('button', { name: 'Write and review', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start Team', exact: true })).toBeDisabled()
  await task.fill('Fix the cart total')
  await expect(page.getByRole('button', { name: 'Start Team', exact: true })).toBeDisabled()

  await page.getByRole('button', { name: 'Write and review', exact: true }).click()

  expect(await dialog.evaluate((node, opened) => node === opened, original)).toBe(true)
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(page.getByLabel('Search Flows')).toBeHidden()
  await expect(page.getByRole('region', { name: 'Selected Flow' })).toBeVisible()
  await expect(task).toHaveValue('Fix the cart total')
  await expect(page.getByRole('button', { name: 'Configure Writes' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Configure Reviews' })).toBeVisible()
  await expect(page.getByLabel('Done when · optional')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Start Team', exact: true })).toBeEnabled()
  await expect(page.getByText('It starts 2 agents')).toBeHidden()
  await page.getByText('Details', { exact: true }).click()
  await expect(page.getByText('It starts 2 agents')).toBeVisible()
  await page.getByRole('button', { name: 'Completion and dry run', exact: true }).click()
  await expect(page.getByLabel('Done when · optional')).toBeVisible()
})

test('Flow selection keeps the dialog, footer and configuration on their reading edges', async ({ page }) => {
  await openFrontDoor(page)
  const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
  const box = (await dialog.boundingBox())!
  const footer = dialog.locator('[data-slot="dialog-footer"]')
  const baseline = await footer.evaluate(node =>
    [...node.querySelectorAll('button, [role="status"], [data-slot="dialog-footer-navigation"] > span')].map(child => {
      const range = document.createRange()
      range.selectNodeContents(child)
      return range.getBoundingClientRect().bottom
    }))
  expect(Math.max(...baseline) - Math.min(...baseline)).toBeLessThanOrEqual(2)
  // The footer stands on the dialog's own sheet: no band, and no line at rest.
  expect(await footer.evaluate(node => [getComputedStyle(node).backgroundColor, getComputedStyle(node).borderTopWidth])).toEqual(['rgba(0, 0, 0, 0)', '0px'])
  await dialog.getByRole('button', { name: 'Write and review', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Configure Writes' })).toBeVisible()
  const chosen = (await dialog.boundingBox())!
  expect(chosen.y).toBeCloseTo(box.y, 0)
  expect(chosen.height).toBeCloseTo(box.height, 0)
  const note = dialog.getByText(/^On usage-based pricing/)
  expect(await note.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(await note.evaluate(node => node.parentElement!.getBoundingClientRect().width), 0)
  const configure = dialog.getByRole('button', { name: 'Configure Writes' })
  await configure.click()
  const settings = dialog.getByRole('group', { name: 'Writes configuration' })
  const popup = settings.locator('xpath=ancestor::*[@data-slot="popover-popup"][1]')
  await expect(settings).toBeVisible()
  const settingsBox = (await popup.boundingBox())!
  const anchor = (await configure.boundingBox())!
  expect(settingsBox.x + settingsBox.width).toBeCloseTo(anchor.x + anchor.width, 0)
  const rows = await settings.locator('[data-slot="row"]').evaluateAll(nodes => nodes.map(node => {
    const label = node.querySelector('[data-slot="row-title"]')!.getBoundingClientRect()
    const control = node.querySelector('[data-slot="row-ctl"]')!.getBoundingClientRect()
    return { left: control.left, right: control.right, alongside: label.left < control.left && label.top < control.bottom && control.top < label.bottom }
  }))
  expect(rows.length).toBeGreaterThanOrEqual(2)
  for (const row of rows) {
    expect(row.alongside).toBe(true)
    expect(row.left).toBeCloseTo(rows[0]!.left, 0)
    expect(row.right).toBeCloseTo(rows[0]!.right, 0)
  }
  await page.keyboard.press('Escape')
  const heading = dialog.getByText('How it runs', { exact: true })
  const zoom = dialog.getByRole('button', { name: 'Zoom in', exact: true })
  await expect(zoom).toBeVisible()
  const centerY = async (node: typeof zoom) => { const bounds = (await node.boundingBox())!; return bounds.y + bounds.height / 2 }
  expect(await centerY(heading)).toBeCloseTo(await centerY(zoom), 0)
  const labels = dialog.locator('[data-slot="flow-route-label"]')
  expect(await labels.count()).toBeGreaterThan(0)
  for (const label of await labels.all()) {
    expect(await label.evaluate(node => {
      const words = node.lastElementChild!
      const box = node.getBoundingClientRect()
      const canvas = node.closest('.react-flow')!.getBoundingClientRect()
      const lines = node.closest('.react-flow')!.querySelectorAll<SVGPathElement>('[data-slot="flow-edge"] path.react-flow__edge-path')
      const crosses = [...lines].some(line => {
        const transform = line.getScreenCTM()!
        for (let at = 0; at <= line.getTotalLength(); at += 2) {
          const point = line.getPointAtLength(at).matrixTransform(transform)
          if (point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom) return true
        }
        return false
      })
      return !crosses && words.scrollHeight <= words.clientHeight + 1 && box.left >= canvas.left - 1 && box.right <= canvas.right + 1 && box.top >= canvas.top - 1
    })).toBe(true)
  }
  await dialog.getByRole('button', { name: 'Details', exact: true }).click()
  const repeat = dialog.getByRole('button', { name: 'Every time…', exact: true })
  await expect(repeat).toBeVisible()
  expect(await repeat.evaluate(node => !!node.closest('[data-slot="row"]'))).toBe(true)
  const started = dialog.getByRole('region', { name: 'Agents this would start' })
  await expect(started.locator('[data-slot="row-title-chip"]').filter({ hasText: 'Unavailable' })).toHaveCount(2)
  // The choices a seat passed over are rows of the same card, never a card inside it.
  const others = started.getByRole('group', { name: /^Other runtime choices for / })
  await expect(others).toHaveCount(2)
  await expect(others.locator('[data-slot="rows"], [data-slot="card"]')).toHaveCount(0)
  const seatTitle = (await started.locator('[data-slot="row-title"]').first().boundingBox())!
  expect((await others.first().locator('[data-slot="row-mark"]').boundingBox())!.x).toBeGreaterThanOrEqual(seatTitle.x - 1)
})

test('a broken shape stays visible with its own reason, never silently dropped from the list', async ({ page }) => {
  await openBrokenFixture(page)
  await page.getByRole('button', { name: 'All Flows', exact: true }).click()
  const broken = page.getByRole('button', { name: 'Broken flow', exact: true })
  await expect(broken).toBeVisible()
  await expect(broken).toContainText('there is no usable Agent called "ghost"')
})

test('keyboard moves from the task to Flow search, picks a card and Escape closes the dialog', async ({ page }) => {
  await openFrontDoor(page)

  await expect(page.getByLabel('What should they do?')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Build your own', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Search Flows')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('button', { name: 'Just a Team', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('button', { name: 'Write and review', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Selected Flow' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toBeFocused()
  await expect(page.getByLabel('Done when · optional')).toBeHidden()
  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(page.getByLabel('Search Flows')).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('fits light, dark and a narrow width with no clipped row', async ({ page }) => {
  for (const width of [1280, 680]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`/preview.html?team-start=picker&theme=${colorScheme}`)
      await page.getByLabel('What should they do?').fill('Fix the cart total')
      await page.getByRole('button', { name: 'Write and review', exact: true }).click()

      const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
      await expect(dialog).toBeVisible()
      // Measure painted geometry: transformed canvas nodes deliberately pan
      // beyond their overflow-hidden viewport; ordinary controls still must fit.
      const overflow = await dialog.evaluate((node) => {
        const rect = node.getBoundingClientRect()
        return [...node.querySelectorAll<HTMLElement>('*')].reduce((max, el) => {
          const box = el.getBoundingClientRect()
          if (!box.width || !box.height) return max
          let left = box.left, right = box.right, top = box.top, bottom = box.bottom
          // Only the graph's pan viewport earns clipping. A clipped task,
          // selected-Flow summary or footer control must still fail this check.
          const canvas = el.closest('.react-flow')
          for (let parent = canvas ? el.parentElement : null; parent && parent !== node; parent = parent.parentElement) {
            const clip = parent.getBoundingClientRect(), style = getComputedStyle(parent)
            if (/(hidden|clip|auto|scroll)/.test(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
            if (/(hidden|clip|auto|scroll)/.test(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
          }
          return right > left && bottom > top ? Math.max(max, rect.left - left, right - rect.right) : max
        }, 0)
      })
      expect(overflow, `front door at ${width}px, ${colorScheme}`).toBeLessThanOrEqual(1)
      const task = await page.getByLabel('What should they do?').boundingBox()
      const selected = await page.getByRole('region', { name: 'Selected Flow' }).boundingBox()
      // The drawing's cards name each step's agent; Who does what's rows change it.
      const card = (role: string) => dialog.locator('.react-flow__node').filter({ has: page.locator('[data-slot="team-role-seat"]').filter({ hasText: role }) })
      const writes = await card('Writes').boundingBox()
      const reviews = await card('Reviews').boundingBox()
      expect(task).not.toBeNull()
      expect(selected).not.toBeNull()
      expect(writes).not.toBeNull()
      expect(reviews).not.toBeNull()
      expect(Math.abs(task!.x - selected!.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(task!.width - selected!.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(writes!.y - reviews!.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(writes!.width - reviews!.width)).toBeLessThanOrEqual(1)
      // Role cards share one graph row, and every role's row above the drawing
      // remains keyboard reachable and opens its own configuration.
      for (const role of ['Writes', 'Reviews']) {
        await page.getByRole('button', { name: `Configure ${role}`, exact: true }).press('Enter')
        await expect(page.getByRole('group', { name: `${role} configuration`, exact: true })).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('group', { name: `${role} configuration`, exact: true })).toBeHidden()
      }
      await expect(page.getByRole('button', { name: 'Start Team', exact: true })).toBeInViewport()
    }
  }
})

// A dialog that arrives beside a recovery banner still lays its form out as the
// container: the action's measure frame fills the dialog's width and draws no
// floating layer of its own. `FrontDoor.test.tsx` owns the banner's copy.
for (const scene of ['flow', 'plain'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`New Team recovery fills the form in ${theme} (${scene})`, async ({ page }) => {
      await page.goto(`/preview.html?workspace-recovery=${scene}&theme=${theme}`)
      const dialog = page.getByRole('dialog', { name: 'New Team' })
      await expect(dialog).toBeVisible()
      const action = dialog.getByRole('button', { name: 'Open storefront', exact: true }).first()
      await expect(action).toBeVisible()
      const frame = action.locator('xpath=ancestor::*[@data-measure][1]')
      await expect(frame).toHaveAttribute('data-measure', 'container')
      const geometry = await frame.evaluate(node => ({
        width: node.getBoundingClientRect().width,
        parent: node.parentElement!.getBoundingClientRect().width,
      }))
      expect(Math.abs(geometry.width - geometry.parent)).toBeLessThanOrEqual(1)
      await expect(frame.locator('[data-floating]')).toHaveCount(0)
      await page.screenshot({ path: `/tmp/issues-1642-${theme}-${scene}.png` })
    })
  }
}
