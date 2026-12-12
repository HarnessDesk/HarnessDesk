import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })


test('Lists R9 empty Teams centres the complete empty state in the page body', async ({ page }) => {
  await openFrame(page, 'frame-wall=teams&frame-empty=1', 'light', 1440)
  const body = page.locator('[data-page-destination="teams"]:visible')
  const empty = body.locator('[data-slot="empty-state"][data-variant="panel"]')
  await expect(empty).toBeVisible()
  await expect(empty.locator('svg')).toHaveCount(1)
  await expect(empty.getByRole('heading', { name: 'No Teams yet', exact: true })).toBeVisible()
  await expect(empty.getByText(/Create a Team/)).toBeVisible()
  await expect(empty.getByRole('button', { name: 'New Team', exact: true })).toBeVisible()

  const geometry = await empty.evaluate(node => {
    const region = node.getBoundingClientRect()
    const children = [...node.children].map(child => child.getBoundingClientRect())
    const contentTop = Math.min(...children.map(box => box.top))
    const contentBottom = Math.max(...children.map(box => box.bottom))
    return { regionCenter: region.y + region.height / 2, contentCenter: contentTop + (contentBottom - contentTop) / 2 }
  })
  expect(Math.abs(geometry.regionCenter - geometry.contentCenter)).toBeLessThanOrEqual(1)
})

test('Lists R9 Library warning fills the card grid measure under Needs attention', async ({ page }) => {
  await openFrame(page, 'frame-wall=library', 'light', 1440)
  const library = page.locator('[data-page-destination="library"]:visible')
  await page.getByRole('radio', { name: /^Needs attention \d+$/ }).click()
  const warning = library.locator('[data-slot="alert"]')
  const list = library.locator('[data-slot="skill-cards"]')
  await expect(warning).toBeVisible()
  await expect(list).toBeVisible()
  const widths = await Promise.all([warning, list].map(async locator => (await locator.boundingBox())!.width))
  expect(Math.abs(widths[0]! - widths[1]!)).toBeLessThanOrEqual(1)
})

test('Lists R9 Library card description occupies no more than two lines', async ({ page }) => {
  await openFrame(page, 'frame-wall=library', 'light', 1440)
  const description = page.locator('[data-page-destination="library"]:visible [data-detail-lines]').first()
  await description.evaluate(node => {
    node.textContent = 'Canvas checks compare the exact output, state and layout of a page. '.repeat(18)
  })
  const geometry = await description.evaluate(node => {
    const box = node.getBoundingClientRect()
    const line = parseFloat(getComputedStyle(node).lineHeight)
    return { height: box.height, line }
  })
  expect(geometry.height).toBeLessThanOrEqual(geometry.line * 2 + 1)
})

test('Lists R9 Agents show each seat mark and the shortened source path', async ({ page }) => {
  await openFrame(page, 'frame-wall=agents', 'light', 1440)
  const agents = page.locator('[data-page-destination="agents"]:visible')
  const cards = agents.locator('[data-slot="agent-card"]')
  await expect(cards).toHaveCount(5)
  await expect(cards.locator('[data-slot="agent-card-face"]')).toHaveCount(5)
  const sources = agents.getByRole('button', { name: 'Sources and precedence', exact: true })
  await expect(sources).toHaveAttribute('aria-expanded', 'false')
  await expect(agents.locator('section[aria-label^="Sources:"]')).toHaveCount(0)
  await sources.click()
  await expect(sources).toHaveAttribute('aria-expanded', 'true')
  const rows = agents.locator('[data-kind="record"]')
  // Five effective roles and one lower-precedence copy; the copy stays in
  // Sources rather than becoming a duplicate role card in the catalogue.
  await expect(rows).toHaveCount(6)
  const faces = rows.locator('[data-slot="row-face"]')
  await expect(faces).toHaveCount(6)
  const faceKinds = await faces.evaluateAll(nodes => nodes.map(node => ({
    runtime: node.querySelector('svg[class*="brand-"]') !== null,
    avatar: node.querySelector('[data-slot="monogram"]') !== null,
    generic: node.querySelector('svg.lucide-bot') !== null,
  })))
  expect(faceKinds.every(face => (face.runtime || face.avatar) && !face.generic)).toBe(true)

  const root = '/work/storefront'
  const project = root.split('/').at(-1)!
  const source = agents.locator('section[aria-label="Sources: Project"] [data-slot="middle-truncate"]')
  await expect(source).toContainText(`${project}/.harnessdesk/agents`)
  await expect(source).toHaveAttribute('title', `${root}/.harnessdesk/agents`)
})

test('Agents keep wrapped controls in the text column and centre each seat mark at 375px', async ({ page }) => {
  await openFrame(page, 'frame-wall=agents', 'dark', 375)
  const cards = page.locator('[data-page-destination="agents"]:visible [data-slot="agent-card"]')
  await expect(cards).toHaveCount(5)
  const records = await cards.evaluateAll(rows => rows.map(row => {
    const box = row.getBoundingClientRect()
    const face = row.querySelector('[data-slot="row-face"]')!.getBoundingClientRect()
    const title = row.querySelector('[data-slot="row-title"]')!.getBoundingClientRect()
    const control = row.querySelector('[data-slot="row-ctl"]')?.getBoundingClientRect()
    return {
      centreOffset: Math.abs(box.top + box.height / 2 - face.top - face.height / 2),
      controlOffset: control && control.top >= title.bottom ? Math.abs(control.left - title.left) : null,
    }
  }))
  const wrapped = records.flatMap(row => row.controlOffset === null ? [] : [row.controlOffset])
  expect(wrapped.length).toBeGreaterThan(0)
  for (const offset of [...records.map(row => row.centreOffset), ...wrapped]) {
    expect(offset).toBeLessThanOrEqual(1)
  }
})

test('Lists R9 Library filter and skill detail use group-level facts', async ({ page }) => {
  await openFrame(page, 'frame-wall=library', 'light', 1440)
  await page.locator('[data-slot="popover-trigger"][title="Filter skills"]').click()
  await expect(page.getByRole('menuitemradio', { name: 'Any agent', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  const skill = page.locator('[data-slot="skill-card"]').filter({ hasText: 'systematic-debugging' })
  await expect(skill).toBeVisible()
  await skill.click()
  const group = page.locator('[data-slot="skill-page"] [data-slot="tool-section"][aria-label="Loaded by"]')
  await expect(group.locator('[data-slot="row"]')).toHaveCount(3)
  await expect(group.getByText('Not read', { exact: true })).toHaveCount(3)
  await expect(group.locator('[data-slot="row"][title$="Installed where this runtime does not look"]')).toHaveCount(3)
  await expect(group.getByText('Read from disk against this build’s table of where each runtime looks — the runtimes themselves were not asked.', { exact: true })).toHaveCount(1)
})

test('Lists R9 Plugins show Active and Built in on the state row', async ({ page }) => {
  await openFrame(page, 'frame-wall=plugins&frame-plugin-page=detail', 'light', 1440)
  const plugin = page.locator('[data-page-destination="plugins"]:visible')
  const row = plugin.locator('[data-slot="row"]').filter({ hasText: 'Active' }).first()
  await expect(row.locator('[data-slot="row-title"]')).toContainText('Active')
  await expect(row.locator('[data-slot="row-title-chip"]')).toHaveText('Built in')
  await expect(plugin.locator('p').filter({ hasText: 'Built in' })).toHaveCount(0)
})
