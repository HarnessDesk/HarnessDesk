import { expect, test } from '@playwright/test'
import { WALL_THEMES } from './frame-wall-destinations'
import { mountFocusFixture } from './focus-ring-fixture'
import { resolvedPx } from './frame-contract-helpers'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })


for (const theme of WALL_THEMES) for (const width of [1440, 720]) {
  test(`Palette result plate keeps the shared content edge inset at ${width} in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await mountFocusFixture(page)
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => {
      const store = (window as unknown as { __hdPreview: { store: { patch: (value: object) => void } } }).__hdPreview.store
      store.patch({
        history: [{
          id: 'flaky-check', runtime: 'sample-agent', title: 'Pin the flaky inventory check',
          preview: 'Inspect the repeated failure', cwd: '/work/storefront',
          status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 20,
        }],
        runtimes: [{
          id: 'sample-agent', name: 'Agent', presentation: { name: 'Agent' },
          capabilities: { searchHistory: false },
        }],
      })
    })
    await page.getByRole('button', { name: 'Open palette', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Command palette' })
    const field = panel.getByRole('searchbox')
    await expect(panel).toBeVisible()
    const emptyBounds = await panel.boundingBox()

    const measure = async () => {
      const bounds = await panel.boundingBox()
      if (!bounds) throw new Error('command palette has no box')
      const edges = await panel.evaluate(element => {
        const input = element.querySelector<HTMLInputElement>('input[type="search"]')!
        const group = element.querySelector<HTMLElement>('[data-menu-group]')!
        const icon = element.querySelector<HTMLElement>('[data-palette-result-icon]')!
        const title = element.querySelector<HTMLElement>('[data-palette-result-title]')!
        const meta = element.querySelector<HTMLElement>('[data-palette-result-meta]')!
        const textEdge = (node: HTMLElement) => node.getBoundingClientRect().x + parseFloat(getComputedStyle(node).paddingLeft)
        return {
          padding: parseFloat(getComputedStyle(element).paddingLeft),
          fieldText: textEdge(input),
          groupText: textEdge(group),
          rowIcon: icon.getBoundingClientRect().x,
          queryBorder: getComputedStyle(input).borderLeftWidth,
          titleInk: getComputedStyle(title).color,
          metaInk: getComputedStyle(meta).color,
          rowLeft: element.querySelector<HTMLElement>('[data-palette-result]')!.getBoundingClientRect().left,
          rowRight: element.querySelector<HTMLElement>('[data-palette-result]')!.getBoundingClientRect().right,
          // The scroller cuts what stands outside it, so a row's plate is only whole when it fits inside.
          listLeft: element.querySelector<HTMLElement>('[data-palette-result]')!.closest<HTMLElement>('[role="listbox"]')!.getBoundingClientRect().left,
          listRight: element.querySelector<HTMLElement>('[data-palette-result]')!.closest<HTMLElement>('[role="listbox"]')!.getBoundingClientRect().right,
          metaRight: meta.getBoundingClientRect().right,
        }
      })
      return { bounds, edges }
    }

    const recent = panel.locator('[data-palette-result]').first()
    await recent.hover()
    const recentEdges = (await measure()).edges
    expect(recentEdges.fieldText).toBeCloseTo(recentEdges.groupText, 1)
    expect(recentEdges.fieldText).toBeCloseTo(recentEdges.rowIcon, 1)
    expect(recentEdges.rowIcon - recentEdges.rowLeft).toBeGreaterThanOrEqual(8)
    expect(recentEdges.rowRight - recentEdges.metaRight).toBeGreaterThanOrEqual(8)

    await field.fill('flaky')
    const result = panel.locator('[data-palette-result]')
    await expect(result).toContainText('flaky')
    await expect(panel.locator('[role="tab"]')).toHaveCount(7)
    await expect(panel.getByRole('tab', { name: 'Projects', exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Include tool output' })).toBeVisible()
    await expect(panel).toContainText('Close')
    await expect(panel).toContainText('Change type')
    await expect(panel).toContainText('Open')

    const { bounds, edges } = await measure()
    expect(bounds.x + bounds.width / 2).toBeCloseTo(width / 2, 1)
    expect(bounds.y).toBeCloseTo(await resolvedPx(page, '--hd-space-6'), 1)
    expect(edges.padding).toBe(await resolvedPx(page, '--hd-inset-dialog'))
    expect(edges.fieldText).toBeCloseTo(edges.groupText, 1)
    expect(edges.fieldText).toBeCloseTo(edges.rowIcon, 1)
    expect(edges.rowIcon - edges.rowLeft).toBeGreaterThanOrEqual(8)
    expect(edges.rowRight - edges.metaRight).toBeGreaterThanOrEqual(8)
    expect(edges.rowLeft).toBeGreaterThanOrEqual(edges.listLeft)
    expect(edges.rowRight).toBeLessThanOrEqual(edges.listRight)
    expect(edges.rowLeft - bounds.x).toBeCloseTo(bounds.x + bounds.width - edges.rowRight, 1)
    expect(edges.queryBorder).toBe('0px')
    expect(edges.titleInk).not.toBe(edges.metaInk)
    expect(edges.rowRight - edges.metaRight).toBeGreaterThanOrEqual(8)

    await field.fill('f')
    await expect.poll(async () => (await panel.boundingBox())?.y ?? -1).toBe(emptyBounds!.y)
    const typedBounds = await panel.boundingBox()
    expect(typedBounds?.x).toBe(emptyBounds?.x)
    expect(typedBounds?.y).toBe(emptyBounds?.y)
    expect(typedBounds?.height).toBe(emptyBounds?.height)
  })
}


test('a project result reopens its recorded workspace alias', async ({ page }) => {
  await mountFocusFixture(page)
  await page.evaluate(() => {
    const held = window as unknown as { __hdPreview: { store: {
      patch(value: object): void
      openWorkspace(path: string): Promise<boolean>
    } }; paletteOpened?: string }
    const store = held.__hdPreview.store
    const history = [{ id: 'notes-thread', runtime: 'sample-agent', title: 'Notes conversation', preview: '',
      cwd: '/work/notes', status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 20, git: null, repo: null }]
    store.patch({ history, historyIdentity: history, runtimes: [], workspace: null,
      workspaces: [{ path: '/links/notes', realPath: '/work/notes', name: 'notes', lastOpenedAt: 1 }] })
    store.openWorkspace = async path => { held.paletteOpened = path; return true }
  })
  await page.getByRole('button', { name: 'Open palette', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Command palette' })
  await panel.getByRole('tab', { name: 'Projects', exact: true }).click()
  await panel.getByRole('searchbox').fill('notes')
  await panel.getByRole('option').filter({ hasText: '1 conversation' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { paletteOpened?: string }).paletteOpened)).toBe('/links/notes')
})

test('searches keep palette chrome steady and show readable result labels and keyboard hints in dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await mountFocusFixture(page)
  await page.evaluate(() => {
    const { store } = (window as unknown as { __hdPreview: { store: {
      patch(value: object): void
      transport: { request(method: string, params: unknown): Promise<unknown> }
    } } }).__hdPreview
    store.patch({ workspace: { path: '/work/storefront', name: 'storefront' }, skills: [{
      name: 'example-templates:artifact-template-financial-operating-model',
      description: 'A financial operating model with quarterly revenue and expense assumptions.',
    }] })
    const request = store.transport.request.bind(store.transport)
    store.transport.request = (method, params) => method === 'workspace/files'
      ? Promise.resolve([{ path: '/work/storefront/terminal-logs', relativePath: 'terminal-logs', kind: 'directory', score: 1 }])
      : request(method, params)
  })
  await page.getByRole('button', { name: 'Open palette', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Command palette' })
  const field = panel.getByRole('searchbox')
  const tab = panel.getByRole('tab', { name: 'Commands', exact: true })
  const chrome = async () => ({ panel: await panel.boundingBox(), tab: await tab.boundingBox() })
  const initial = await chrome()
  await field.fill('Terminal')
  await expect(panel.getByRole('option', { name: /^Show Terminal/ }).locator('kbd')).toHaveText(/Ctrl \+ /)
  await expect(panel.getByRole('option', { name: /^terminal-logs/ }).locator('.lucide-folder')).toBeVisible()
  expect(await chrome()).toEqual(initial)
  await field.fill('financial')
  const skill = panel.getByRole('option', { name: /^\/example-templates/ })
  // The name is whole, however long, and the description never runs into it.
  await expect(skill.locator('[data-palette-result-title]')).toHaveText('/example-templates:artifact-template-financial-operating-model')
  await expect(skill.locator('b')).toHaveText('financial')
  expect(await skill.evaluate(node => {
    const label = node.querySelector('[data-palette-result-title]')!.getBoundingClientRect()
    const meta = node.querySelector('[data-palette-result-meta]')!.getBoundingClientRect()
    // Beside the name with room between, or on the line under it.
    return meta.top >= label.bottom || meta.left - label.right > 8
  })).toBe(true)
  expect(await chrome()).toEqual(initial)
  const surface = await panel.evaluate(node => {
    const elevated = document.createElement('span')
    elevated.style.background = 'var(--hd-card-raised)'
    node.append(elevated)
    const matches = getComputedStyle(node).backgroundColor === getComputedStyle(elevated).backgroundColor
    elevated.remove()
    return matches
  })
  expect(surface).toBe(true)
})
