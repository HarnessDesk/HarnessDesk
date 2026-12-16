import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test } from '@playwright/test'

test('draws a reply in both themes and opens its larger view', async ({ page }) => {
  const errors: string[] = []
  const renderRequests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text())
  })
  page.on('request', request => {
    if (/\/(?:diagram-(?:frame|renderer)|mermaid\.min)[.-]/.test(request.url())) renderRequests.push(request.url())
  })
  await page.goto('/design.html?view=message')
  await page.waitForLoadState('networkidle')
  expect(renderRequests).toEqual([])
  await page.goto('/design.html?view=code')

  const plate = page.getByTestId('markdown-diagram-sample')
  const image = plate.getByAltText('Diagram: Delivery path')
  await plate.scrollIntoViewIfNeeded()
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  const lightSource = await image.getAttribute('src')
  expect(lightSource).toMatch(/^data:image\/svg\+xml,/)

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(image).not.toHaveAttribute('src', lightSource!)
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  const rendered = renderRequests.length
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(image).toHaveAttribute('src', lightSource!)
  expect(renderRequests).toHaveLength(rendered)

  await page.evaluate(() => document.body.style.setProperty('--hd-code-fill', '#dbeafe'))
  await expect(image).not.toHaveAttribute('src', lightSource!)
  await page.evaluate(() => document.body.style.removeProperty('--hd-code-fill'))
  await expect(image).toHaveAttribute('src', lightSource!)

  const diagram = plate.getByRole('radio', { name: 'Diagram' })
  const diagramHeight = (await plate.boundingBox())?.height
  await diagram.focus()
  await diagram.press('ArrowRight')
  await expect(plate.getByRole('radio', { name: 'Code' })).toBeChecked()
  await expect(plate.locator('pre code')).toContainText('flowchart LR')
  await expect(image).toHaveCount(0)
  expect((await plate.boundingBox())?.height).toBe(diagramHeight)
  await plate.getByRole('radio', { name: 'Code' }).press('ArrowLeft')
  await image.click()
  await expect(page.getByRole('dialog', { name: 'Diagram: Delivery path' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(plate.locator('svg:not(button svg)')).toHaveCount(0)
  const invalid = page.getByTestId('markdown-diagram-failure-sample')
  await invalid.scrollIntoViewIfNeeded()
  await expect(invalid.getByText('This diagram could not be drawn.')).toBeVisible()
  await expect(invalid.locator('pre code')).toContainText('A -->')
  await expect(invalid.locator('img')).toHaveCount(0)
  await expect(page.locator('iframe[data-diagram-renderer]')).toHaveCount(0)
  await expect(image).toHaveCount(0)
  expect((await plate.boundingBox())?.height).toBe(diagramHeight)
  expect(errors).toEqual([])
})

test('draws seven ordinary diagram types in an opaque frame', async ({ page }, info) => {
  const resources: string[] = []
  const sandboxFlags: (string | null)[] = []
  const origins: string[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text())
  })
  await page.route(/\/mermaid\.min(?:-[^/]+)?\.js(?:\?|$)/, async route => {
    const request = route.request()
    // Vite's dev server also serves a module that exports the asset's URL.
    if (!new URL(request.url()).searchParams.has('url')) origins.push(await request.frame().evaluate(() => self.origin))
    await route.continue()
  })
  page.on('request', request => { if (request.url().includes('example.com')) resources.push(request.url()) })
  const root = await page.goto('/design.html?view=code')
  if (info.config.metadata.diagramProduction) {
    expect(root?.headers()['content-security-policy']).toContain("script-src 'self'")
    expect(root?.headers()['access-control-allow-origin']).toBeUndefined()
  }
  await page.exposeFunction('recordDiagramSandbox', (flags: string | null) => sandboxFlags.push(flags))
  await page.evaluate(() => {
    const record = (window as unknown as { recordDiagramSandbox(flags: string | null): void }).recordDiagramSandbox
    new MutationObserver(records => {
      for (const recordSet of records) {
        for (const node of recordSet.addedNodes) {
          if (node instanceof HTMLIFrameElement && node.hasAttribute('data-diagram-renderer')) record(node.getAttribute('sandbox'))
        }
      }
    }).observe(document.body, { childList: true })
  })
  const specimens = {
    flow: ['Check', 'Count', 'Limit', 'x < y', '%%{init:sample}%%'],
    sequence: ['Read', 'Review', 'Open reply'],
    class: ['Document', 'Report'],
    state: ['Draft', 'Review complete'],
    er: ['CUSTOMER', 'ORDER'],
    gantt: ['Review', 'Publish'],
    pie: ['Review', 'Publish'],
  }
  for (const [kind, labels] of Object.entries(specimens)) {
    const sample = page.getByTestId(`reply-diagram-${kind}`)
    await sample.scrollIntoViewIfNeeded()
    const image = sample.locator('img')
    await expect(image, kind).toBeVisible()
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
    const svg = await image.evaluate((node: HTMLImageElement) => {
      const text = decodeURIComponent(node.src.slice('data:image/svg+xml,'.length))
      const xml = new DOMParser().parseFromString(text, 'image/svg+xml')
      return {
        label: xml.querySelector('svg')?.textContent,
        lines: Array.from(xml.querySelectorAll('text > tspan'), line => line.textContent?.trim()),
        htmlLabels: xml.querySelectorAll('foreignObject').length,
      }
    })
    expect(svg.htmlLabels).toBe(0)
    for (const label of labels) expect(svg.label).toContain(label)
    if (kind === 'flow') expect(svg.lines).toEqual(expect.arrayContaining(['Check', 'Count', 'Limit', 'x < y']))
  }
  expect(sandboxFlags.length).toBeGreaterThan(0)
  expect(new Set(sandboxFlags)).toEqual(new Set(['allow-scripts']))
  expect(new Set(origins)).toEqual(new Set(['null']))
  expect(resources).toEqual([])
  expect(errors).toEqual([])
})

test('keeps the reading position when a reply completes and the diagram fails', async ({ page }) => {
  await page.goto('/design.html?view=code')
  const fixture = page.getByTestId('diagram-reading')
  await fixture.scrollIntoViewIfNeeded()
  const scroller = fixture.locator('[data-transcript]')
  const anchor = fixture.getByTestId('diagram-reading-position')
  const code = scroller.locator('[data-code-block]')
  await expect(code.locator('pre code')).toContainText('A -->')
  await expect(code.getByText('This diagram could not be drawn.')).toHaveCount(0)
  const top = () => anchor.evaluate(node => node.getBoundingClientRect().top - node.parentElement!.getBoundingClientRect().top)
  await anchor.evaluate(node => {
    const scroll = node.parentElement!
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 48
  })
  const position = await top()
  expect(position).toBeCloseTo(48, 0)
  await fixture.getByRole('button', { name: 'Finish reply' }).evaluate((node: HTMLButtonElement) => node.click())
  await expect(code.getByText('This diagram could not be drawn.')).toBeVisible()
  await expect.poll(top).toBeCloseTo(position, 0)
})

test('keeps the renderer outside the production entry graphs and ships its licence', async ({}, info) => {
  test.skip(!info.config.metadata.diagramProduction, 'requires the production UI and website demo builds')
  const ui = 'packages/ui'
  const dist = path.join(ui, 'dist')
  const manifest = JSON.parse(await readFile(path.join(dist, '.vite/manifest.json'), 'utf8')) as Record<string, {
    file: string
    imports?: string[]
  }>
  const eager = new Set<string>()
  const visit = (id: string) => {
    if (eager.has(id)) return
    eager.add(id)
    for (const dependency of manifest[id]?.imports ?? []) visit(dependency)
  }
  visit('index.html')
  visit('design.html')
  for (const id of eager) {
    const { file } = manifest[id]!
    expect(id).not.toMatch(/mermaid|diagram-(frame|renderer)/)
    expect(await readFile(path.join(dist, file), 'utf8')).not.toMatch(/mermaid version|no diagram type detected|drawReplyDiagram/i)
  }
  const licence = await readFile('licenses/MIT-mermaid.txt', 'utf8')
  for (const build of ['dist', 'dist-site-demo']) {
    expect(await readFile(path.join(ui, build, 'licenses/MIT-mermaid.txt'), 'utf8')).toBe(licence)
    expect(await readFile(path.join(ui, build, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toContain('licenses/MIT-mermaid.txt')
  }
})
