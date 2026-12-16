import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test, type Locator, type Page } from '@playwright/test'

import { hostileDiagrams, reviewDiagrams, strictLabelDifferences } from './reply-diagrams-cases'

test.describe.configure({ timeout: 90_000 })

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
  await expect(image).toBeVisible({ timeout: 30_000 })
  await waitForImage(image)
  const lightSource = await image.getAttribute('src')
  expect(lightSource).toMatch(/^data:image\/svg\+xml,/)

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(image).not.toHaveAttribute('src', lightSource!, { timeout: 30_000 })
  await waitForImage(image)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(image).toHaveAttribute('src', lightSource!, { timeout: 30_000 })

  await page.evaluate(() => document.body.style.setProperty('--hd-background', '#dbeafe'))
  await expect(image).not.toHaveAttribute('src', lightSource!, { timeout: 30_000 })
  await page.evaluate(() => document.body.style.removeProperty('--hd-background'))
  await expect(image).toHaveAttribute('src', lightSource!, { timeout: 30_000 })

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
  await expect(invalid.getByText('This diagram could not be drawn.')).toBeVisible({ timeout: 30_000 })
  await expect(invalid.locator('pre code')).toContainText('A -->')
  await expect(invalid.locator('img')).toHaveCount(0)
  await expect(page.locator('iframe[data-diagram-renderer]')).toHaveCount(1)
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
    flow: ['Check', 'Count', 'Limit', 'x < y', 'Collect results'],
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
    await expect(image, kind).toBeVisible({ timeout: 30_000 })
    await waitForImage(image)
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
  for (const frame of page.frames().filter(frame => frame.url() === 'about:srcdoc')) {
    origins.push(await frame.evaluate(() => self.origin))
  }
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
  await expect(code.getByText('This diagram could not be drawn.')).toBeVisible({ timeout: 30_000 })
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

const replyFence = (source: string) => '\`\`\`mermaid\n' + source + '\n\`\`\`'

async function diagramSource(page: Page, sources: readonly string[]) {
  await page.goto('/design.html?view=code')
  const fixture = page.getByTestId('diagram-source')
  await fixture.getByRole('textbox', { name: 'Reply Markdown' }).fill(sources.map(replyFence).join('\n\n'))
  return fixture
}

const waitForImage = async (image: Locator) => {
  await expect(image).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)
}

const svgText = (image: Locator) => image.evaluate((node: HTMLImageElement) => {
  const svg = new DOMParser().parseFromString(decodeURIComponent(node.src.slice('data:image/svg+xml,'.length)), 'image/svg+xml')
  return Array.from(svg.querySelectorAll('text, title'), text => text.textContent).join('\n')
})

test('draws and checks the labels of all 37 review inputs in one page', async ({ page }, info) => {
  test.setTimeout(120_000)
  expect(reviewDiagrams).toHaveLength(37)
  const fixture = await diagramSource(page, reviewDiagrams.map(([source]) => source))
  await fixture.getByRole('button', { name: 'Finish reply' }).click()
  for (const [index, [source, ...labels]] of reviewDiagrams.entries()) {
    const plate = fixture.locator('[data-code-block]').nth(index)
    await plate.evaluate(node => node.scrollIntoView({ block: 'start' }))
    const image = plate.locator('img')
    const fallback = plate.getByText('This diagram could not be drawn.')
    await expect(image.or(fallback)).toBeVisible({ timeout: 30_000 })
    if (await fallback.isVisible()) {
      expect.soft(false, source).toBe(true)
      continue
    }
    await waitForImage(image)
    const drawn = await svgText(image)
    const nativeLabel = strictLabelDifferences.get(source)
    if (nativeLabel) {
      info.annotations.push({ type: 'strict renderer label difference', description: source })
      expect.soft(drawn.split('\n'), source).toContain(nativeLabel)
      expect.soft(drawn, source).not.toContain(labels[0])
      await plate.getByRole('radio', { name: 'Code' }).evaluate((node: HTMLButtonElement) => node.click())
      expect.soft(await plate.locator('pre code').textContent(), source).toBe(source + '\n')
    } else {
      for (const label of labels) expect.soft(drawn.replace(/\s/g, ''), source).toContain(label.replace(/\s/g, ''))
    }
  }
})

test('isolates hostile source from requests, navigation and the parent document', async ({ page, context }) => {
  test.setTimeout(90_000)
  const intercepted: string[] = []
  await context.route('https://diagram-probe.invalid/**', route => {
    intercepted.push(route.request().url())
    return route.abort()
  })
  const fixture = await diagramSource(page, hostileDiagrams)
  const sketch = fixture.locator('[data-transcript]')
  const requests: string[] = []
  const blocked: string[] = []
  page.on('requestfailed', request => {
    if (/(?:^csp$|ERR_BLOCKED_BY_CSP)/i.test(request.failure()?.errorText ?? '')) blocked.push(request.url())
  })
  const popups: string[] = []
  const navigations: string[] = []
  page.on('request', request => {
    if (request.frame() !== page.mainFrame() || request.url().includes('diagram-probe.invalid')) {
      requests.push(request.url())
    }
  })
  page.on('popup', popup => popups.push(popup.url()))
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame() || frame.url() !== 'about:srcdoc') navigations.push(frame.url())
  })
  await sketch.evaluate(node => { node.ownerDocument.documentElement.dataset.diagramSentinel = 'unchanged' })
  await fixture.getByRole('button', { name: 'Finish reply' }).click()

  for (const plate of await sketch.locator('[data-code-block]').all()) {
    await plate.evaluate(node => node.scrollIntoView({ block: 'start' }))
    const image = plate.locator('img')
    await expect(image.or(plate.getByText('This diagram could not be drawn.'))).toBeVisible({ timeout: 30_000 })
    if (await image.isVisible()) {
      await waitForImage(image)
      await expect(image).toHaveAttribute('src', /^data:image\/svg\+xml,/)
      const svg = await image.getAttribute('src')
      expect(decodeURIComponent(svg!)).not.toContain('<foreignObject')
      await image.click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
    }
  }
  expect(intercepted).toEqual([])
  const delivered = new Set(requests.filter(url => !blocked.includes(url)).map(url => new URL(url).pathname))
  expect([...delivered]).toHaveLength(2)
  expect([...delivered].some(url => /\/mermaid\.min(?:-[^/]+)?\.js$/.test(url))).toBe(true)
  expect([...delivered].some(url => /\/diagram-frame(?:-[^/]+)?\.js$/.test(url))).toBe(true)
  expect(popups).toEqual([])
  expect(navigations).toEqual([])
  expect(await sketch.evaluate(node => ({
    sentinel: node.ownerDocument.documentElement.dataset.diagramSentinel,
    probe: node.ownerDocument.documentElement.dataset.diagramProbe,
    insertedMarkup: node.querySelectorAll('script, foreignObject, a, img:not([src^="data:image/svg+xml,"])').length,
  }))).toEqual({ sentinel: 'unchanged', probe: undefined, insertedMarkup: 0 })
})

test('keeps a connecting line from showing through its label', async ({ page }) => {
  const fixture = await diagramSource(page, ['flowchart LR\nA -- yes --> B'])
  await fixture.getByRole('button', { name: 'Finish reply' }).click()
  const image = fixture.locator('img')
  await waitForImage(image)
  const label = await image.evaluate((node: HTMLImageElement) => {
    const host = document.body.appendChild(document.createElement('div'))
    host.innerHTML = decodeURIComponent(node.src.slice(node.src.indexOf(',') + 1))
    const { opacity, fill } = getComputedStyle(host.querySelector('.edgeLabel rect')!)
    host.remove()
    return { opacity, fill }
  })
  const stage = await image.evaluate(node => getComputedStyle(node.closest('[data-code-block]')!).backgroundColor)
  expect(label).toEqual({ opacity: '1', fill: stage })
  await fixture.getByRole('radio', { name: 'Code' }).click()
  expect(await fixture.locator('[data-code-block]').evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(stage)
})

test('keeps author styles on a light stage in both themes', async ({ page }) => {
  const source = 'flowchart LR\nA --> B\nstyle A fill:#abc123\nclassDef finished fill:#123abc\nclass B finished\nlinkStyle 0 stroke:#654321'
  const fixture = await diagramSource(page, [source])
  await fixture.getByRole('button', { name: 'Finish reply' }).click()
  const image = fixture.locator('img')
  await waitForImage(image)
  const light = await image.getAttribute('src')
  const svg = decodeURIComponent(light!)
  for (const color of ['#abc123', '#123abc', '#654321']) expect(svg).toContain(color)
  const stage = () => image.evaluate(node => getComputedStyle(node.closest('[data-diagram-stage]')!).backgroundColor)
  const lightStage = await stage()
  expect(lightStage).not.toBe('rgba(0, 0, 0, 0)')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('body')).toHaveAttribute('data-hd-dark-theme', '')
  await expect(image).toHaveAttribute('src', light!)
  expect(await stage()).toBe(lightStage)
  expect(svg).toContain(`data-diagram-ground="" style="fill: ${lightStage};"`)
})

test('keeps a long fence in Code while reading and reveals the current Find line', async ({ page }) => {
  const source = ['flowchart TD', 'A["Needle start"]', ...Array.from({ length: 60 }, (_, i) => '%% Line ' + i), 'A --> B["Needle end"]'].join('\n')
  const fixture = await diagramSource(page, [source])
  const transcript = fixture.locator('[data-transcript]')
  await transcript.scrollIntoViewIfNeeded()
  const position = await transcript.evaluate(node => {
    node.scrollTop = 470
    return node.scrollTop
  })
  expect(position).toBe(470)
  await fixture.getByRole('button', { name: 'Finish reply' }).evaluate((node: HTMLButtonElement) => node.click())
  await expect(transcript.locator('[data-diagram-stage] pre')).toBeVisible()
  expect(await transcript.evaluate(node => node.scrollTop)).toBe(470)
  const code = fixture.getByRole('radio', { name: 'Code' })
  await expect(code).toBeChecked({ timeout: 30_000 })
  await fixture.getByRole('radio', { name: 'Diagram' }).evaluate((node: HTMLButtonElement) => node.click())
  await waitForImage(fixture.locator('img'))
  await fixture.getByRole('button', { name: 'Find in reply' }).click()
  await fixture.getByRole('textbox', { name: 'Find in conversation' }).fill('Needle')
  const activeIsVisible = (label: string) => page.evaluate(expected => {
    const registry = CSS as unknown as { highlights: Map<string, Set<Range>> }
    const range = [...(registry.highlights.get('hd-find-active') ?? [])][0]
    if (!range) return false
    const code = range.startContainer.parentElement!
    const line = range.getBoundingClientRect()
    const stage = code.closest('[data-diagram-stage]')!.getBoundingClientRect()
    const viewport = code.closest('[data-transcript]')!.getBoundingClientRect()
    return code.textContent!.slice(range.startOffset).startsWith(expected) &&
      line.top >= Math.max(stage.top, viewport.top) && line.bottom <= Math.min(stage.bottom, viewport.bottom)
  }, label)
  await expect.poll(() => activeIsVisible('Needle start')).toBe(true)
  await fixture.getByRole('textbox', { name: 'Find in conversation' }).press('Enter')
  await expect.poll(() => activeIsVisible('Needle end')).toBe(true)
  await page.keyboard.press('Escape')
  await expect(fixture.locator('img')).toBeVisible()
})

test('releases a held Code view after the plate leaves the transcript viewport', async ({ page }) => {
  const long = 'flowchart LR\nA --> B\n' + '%% Source comment\n'.repeat(60)
  const tail = 'flowchart LR\nC --> D\n' + '%% Source comment\n'.repeat(30)
  const fixture = await diagramSource(page, [long, tail, 'flowchart LR\nE --> F'])
  const transcript = fixture.locator('[data-transcript]')
  await transcript.scrollIntoViewIfNeeded()
  const first = transcript.locator('[data-code-block]').first()
  await transcript.evaluate(node => { node.scrollTop = 470 })
  await fixture.getByRole('button', { name: 'Finish reply' }).evaluate((node: HTMLButtonElement) => node.click())
  await expect(first.getByRole('radio', { name: 'Code' })).toBeChecked({ timeout: 30_000 })
  await transcript.evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect(first.getByRole('radio', { name: 'Diagram' })).toBeChecked()
  await transcript.evaluate(node => { node.scrollTop = 0 })
  await waitForImage(first.locator('img'))
})

test('measures a small cold draw and a warm cache miss on the same frame', async ({ page }, info) => {
  let moduleUrl = '/src/lib/diagram-renderer.ts'
  if (info.config.metadata.diagramProduction) {
    const manifest = JSON.parse(await readFile('packages/ui/dist/.vite/manifest.json', 'utf8'))
    moduleUrl = '/' + manifest['src/lib/diagram-renderer.ts'].file
  }
  await page.goto('/design.html?view=message')
  const elapsed = await page.evaluate(async url => {
    const palette = {
      dark: false, background: '#fff', node: '#eee', ink: '#222', line: '#666', font: 'sans-serif', size: '14px',
    }
    const source = 'flowchart LR\nDraft --> Review'
    const signal = new AbortController().signal
    const started = performance.now()
    const { renderDiagram } = await import(url)
    const draw = async (code: string) => {
      const result = await renderDiagram(code, palette, signal)
      const image = new Image()
      image.src = result.url
      await image.decode()
    }
    await draw(source)
    const cold = performance.now() - started
    const frame = document.querySelector('iframe[data-diagram-renderer]')
    const warmStarted = performance.now()
    await draw(source + '\n%% fresh source key')
    const warm = performance.now() - warmStarted
    return { cold, warm, reused: Boolean(frame && frame === document.querySelector('iframe[data-diagram-renderer]')) }
  }, moduleUrl)
  expect(elapsed.reused).toBe(true)
  console.log(`Small diagram: cold ${elapsed.cold.toFixed(0)} ms, warm ${elapsed.warm.toFixed(0)} ms (distinct source, same frame)`)
})
