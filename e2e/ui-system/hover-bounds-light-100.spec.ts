import { mkdirSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { armedDraft, auditHover, checkHoverBounds, hoverBoundsDefaults, hoverBoundsDestinations, hoverBoundsViewport, openFrame } from './hover-bounds-cases'

const theme = 'light'
const scale = 1

test.use(hoverBoundsDefaults)

test.describe(`${theme} · ${scale * 100}%`, () => {
  test.use(hoverBoundsViewport(scale))
  for (const destination of hoverBoundsDestinations) {
    test(`${destination.id} hover bounds`, ({ page }, info) => checkHoverBounds(page, info, destination, theme))
  }
})

test('fractional hover geometry accepts even padding and rejects missing or uneven padding', async ({ page }) => {
  await page.setContent(`<!doctype html><style>
    :root { --hd-radius-sm: 6px; }
    section { display: flex; gap: 12px; margin-left: 13.3px; zoom: 1.5; }
    button { display: inline-flex; justify-content: center; padding: 0 4px;
      border: none; border-radius: var(--hd-radius-sm); background: transparent; font: 13px Arial; }
    button:hover { background: #ddd; }
    #flush { padding-right: 0; }
    #uneven { padding-right: 7px; font-family: serif; }
  </style>
  <section>
    <button>Even padding</button>
    <button id="flush">Flush label</button>
    <button id="uneven">Uneven padding</button>
  </section>`)
  await page.getByRole('button', { name: 'Uneven padding' }).hover()
  const result = await auditHover(page)
  expect(result).toMatchObject({ candidates: 3, fills: 3 })
  expect(result.offenders.map(({ name, failures }) => [name, failures.map(failure => failure.split(' ')[0])])).toEqual([
    ['Flush label', ['insets']],
    ['Uneven padding', ['insets']],
  ])
})

test('armed draft keeps even folder and Details hover bounds', async ({ page }) => {
  await openFrame(page, { id: 'owner-cases', query: armedDraft }, 'light')
  const toolbar = page.locator('[data-slot="composer-tools"]:visible').last()
  const folder = toolbar.locator('button').filter({ has: page.locator('[data-composer-folder-name]') })
  const worktree = toolbar.getByRole('button', { name: 'New worktree', exact: true })
  const rail = page.getByRole('button', { name: 'Toggle rail', exact: true })
  const evidence = process.env.HOVER_EVIDENCE
  if (evidence) mkdirSync('output/hover-evidence', { recursive: true })
  const capture = async (number: number, clip: { x: number; y: number; width: number; height: number }) => {
    if (evidence) await page.screenshot({ path: `output/hover-evidence/${evidence}-${number}.png`, clip })
  }
  if (await rail.getAttribute('aria-expanded') === 'true') await rail.click()
  await expect(folder).toBeVisible()
  await expect(worktree).toBeVisible()
  const a = (await folder.boundingBox())!, b = (await worktree.boundingBox())!
  const composerCrop = { x: a.x - 36, y: a.y - 16, width: b.x + b.width - a.x + 52, height: Math.max(a.height, b.height) + 32 }
  await folder.hover()
  await capture(3, composerCrop)
  await worktree.hover()
  await capture(4, composerCrop)
  const horizontalPadding = (button: Element) => {
    const css = getComputedStyle(button)
    return [parseFloat(css.paddingLeft), parseFloat(css.paddingRight)]
  }
  const folderPadding = await folder.evaluate(horizontalPadding)
  const worktreePadding = await worktree.evaluate(horizontalPadding)

  if (await rail.getAttribute('aria-expanded') !== 'true') await rail.click()
  const card = page.getByRole('region', { name: 'Starts in', exact: true })
  const details = card.getByRole('button', { name: 'Details', exact: true })
  await details.hover()
  const c = (await card.boundingBox())!
  const d = (await details.boundingBox())!
  await capture(2, { x: c.x - 8, y: c.y - 8, width: c.width + 16, height: c.height + 16 })
  expect.soft(folderPadding).toEqual(worktreePadding)
  expect.soft(Math.min(...folderPadding)).toBeGreaterThanOrEqual(4)
  const inset = [d.x - c.x, c.x + c.width - d.x - d.width, c.y + c.height - d.y - d.height]
  expect(Math.max(...inset) - Math.min(...inset)).toBeLessThanOrEqual(0.5)
  const rowEdge = await card.locator('[data-slot="summary-item"]').first().evaluate(row =>
    row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft))
  const label = (await details.getByText('Details', { exact: true }).boundingBox())!
  expect(Math.abs(label.x - rowEdge)).toBeLessThanOrEqual(0.5)
  await details.click()
  await expect(card.getByText(/Source folder; the worktree is made/)).toBeVisible()
  await details.press('Space')
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await folder.click()
  await expect(page.getByRole('menuitem', { name: 'Choose folder…' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(folder).toBeFocused()
})
