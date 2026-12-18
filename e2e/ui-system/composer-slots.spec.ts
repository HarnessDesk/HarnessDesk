import { expect, test, type Page } from '@playwright/test'
import expectedFolds from './composer-slot-record.json' with { type: 'json' }

const shapes = ['Assistant A', 'Assistant B', 'Assistant C', 'Assistant D']
const slots = ['add', 'work-in', 'agent', 'permissions', 'mode', 'extension', 'more', 'context', 'model', 'send']

test('permission modes keep their chosen label in draft and live composers', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto('/preview.html?composer-slots&isolate')
  for (const layout of ['draft', 'live']) {
    const composer = page.locator(`[data-permission-mode-case="${layout}"]`)
    await expect(composer).toBeVisible()
    await expect(composer.getByText('This runtime has no permission setting', { exact: true })).toHaveCount(0)
    await expect(composer.locator('[title="This runtime has no permission setting"]')).toHaveCount(0)
    await expect(composer.locator('[data-composer-track="permissions"]')).toHaveCount(1)
    // The value, not the quieter kind word that leads it while there is room.
    const label = composer.locator('[data-composer-track="permissions"] [data-slot="text"][data-role="row"]')
    await expect(label).toHaveText('Accept edits')
    await expect(label).toBeVisible()
    await expect(composer.getByRole('button', { name: 'Collaboration mode: Act' })).toBeVisible()
  }
})

// A new conversation at the composer width of a 1280px window with its side
// panel open showed the permission chip's shield alone, though the row had
// room for its words (blind test round 23). A short level reads its kind word
// and value there; a long one keeps its value. The agent keeps its name.
test('a new conversation in a 1280px window names its permission and its agent', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto('/preview.html?composer-slots&isolate')
  const rows = page.locator('[data-window-1280-case] [data-slot="composer-tools"]')
  await expect(rows).toHaveCount(2)
  const [short, long] = [rows.nth(0), rows.nth(1)]
  await expect(short.locator('[data-composer-kind]')).toBeVisible()
  await expect(short.locator('[data-composer-track="permissions"] [data-slot="text"][data-role="row"]')).toHaveText('Auto')
  await expect(long.locator('[data-composer-kind]')).toHaveCount(0)
  await expect(long.locator('[data-composer-track="permissions"] [data-slot="text"][data-role="row"]')).toHaveText('Workspace write')
  for (const row of [short, long]) {
    await expect(row.locator('[data-composer-track="agent"] [data-slot="text"]')).toHaveText('Agent')
    expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  }
})

test('shared provider labels keep the draft controls and the selected live model readable', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 820 })
  await page.goto('/preview.html?composer-slots&isolate')
  const example = page.locator('[data-provider-models-case]')
  const draft = example.locator('[data-composer-layout="draft"]')
  const live = example.locator('[data-composer-layout="live"]')
  const chosenDraft = draft.locator('[data-composer-track="model"] button')
  await expect(chosenDraft).toHaveAttribute('title', /^Comet Contributor Edition/)
  const liveModel = live.locator('[data-composer-track="model"] [data-role="row"]')
  await expect(liveModel).toHaveText('Pulsar Compact 1.4 Free')
  await expect.poll(() => liveModel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  const folder = draft.locator('[data-composer-folder-name]')
  await expect(folder).toHaveText('project-1')
  await expect.poll(() => folder.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await expect(draft.locator('[data-composer-track="agent"] [data-slot="text"]')).toHaveText('Example')
  await expect(draft.locator('[data-composer-track="permissions"] [data-role="row"]')).toHaveText('Ask first')

  await chosenDraft.click()
  await expect(page.getByRole('menuitemradio', { name: 'Pulsar Compact 1.4 Free' })).toBeVisible()
  await expect(page.getByText('Sets the model for this and future new conversations with this agent.')).toBeVisible()
  await page.getByRole('menuitem', { name: /^More models/ }).hover()
  const flyout = page.locator('[data-slot="dropdown-menu-sub-content"]')
  await expect(flyout).toBeVisible()
  await expect(flyout.locator('[data-menu-group]')).toHaveText('Example Studio')
  const last = flyout.getByRole('menuitemradio', { name: 'Comet Model 28' })
  await last.scrollIntoViewIfNeeded()
  const bounds = (await flyout.boundingBox())!
  const lastRow = (await last.boundingBox())!
  expect(lastRow.y + lastRow.height).toBeLessThanOrEqual(bounds.y + bounds.height)
})

const aligned = (page: Page, width: string, layout: 'draft' | 'live') => page.evaluate(({ width, layout, shapes, slots }) => {
  const testedSlots = layout === 'draft' ? slots : slots.filter((slot) => slot !== 'work-in')
  const positions: Record<string, number[]> = Object.fromEntries(testedSlots.map((slot) => [slot, []]))
  let naturalWidths = true, separated = true
  for (const shape of shapes) {
    const section = document.querySelector<HTMLElement>(`[data-composer-width="${width}"] [data-composer-shape="${shape}"]`)
    const toolbar = section?.querySelector<HTMLElement>(`[data-composer-layout="${layout}"]`)
    if (!toolbar) return { aligned: false, positions }
    for (const slot of testedSlots) {
      const track = toolbar.querySelector<HTMLElement>(`[data-composer-track="${slot}"]`)
      if (!track) {
        if (slot === 'mode' && shape === 'Assistant C') continue
        return { aligned: false, positions }
      }
      positions[slot]?.push(Math.round(track.getBoundingClientRect().left))
      if (['permissions', 'mode'].includes(slot) && !track.hasAttribute('data-folded')) {
        const intrinsic = track.cloneNode(true) as HTMLElement
        intrinsic.style.width = 'max-content'
        intrinsic.style.position = 'absolute'
        intrinsic.style.visibility = 'hidden'
        toolbar.append(intrinsic)
        naturalWidths &&= Math.abs(track.getBoundingClientRect().width - intrinsic.getBoundingClientRect().width) <= 1
        intrinsic.remove()
      }
      const previous = track.previousElementSibling
      const minGap = width === '320' ? 1 : 3
      if (previous && previous.matches('[data-composer-track]'))
        separated &&= track.getBoundingClientRect().left >= previous.getBoundingClientRect().right + minGap
    }
  }
  return {
    // R12.1 permits natural selected-value widths. Outer anchors still line
    // up across shapes. An absent mode gives the shrinkable folder more room;
    // the following controls may move, and each natural track still fits exactly.
    aligned: Object.entries(positions).every(([slot, xs]) => xs.length === shapes.length - (slot === 'mode' ? 1 : 0)
      && (!['add', 'work-in', 'send'].includes(slot) || new Set(xs).size === 1)) && naturalWidths && separated,
    positions,
  }
}, { width, layout, shapes, slots })

// Values and facts never shorten. The agent's name is a name, and names
// truncate (AGENTS.md rule 9): its fixed track is sized for the real column,
// where widening it even 8px costs a longer agent its permission word
// (composer-permissions at --hd-column). So the agent label is held to a
// different promise — its whole name stays in the trigger's title.
const labelsUntruncated = (page: Page, width: string, layout: 'draft' | 'live') => page.evaluate(({ width, layout }) => {
  const labels = document.querySelectorAll<HTMLElement>(`[data-composer-width="${width}"] [data-composer-layout="${layout}"] [data-composer-track]:not([data-composer-track="agent"]) [data-slot="text"]`)
  return labels.length > 0 && [...labels].every((label) => label.scrollWidth <= label.clientWidth)
}, { width, layout })

const liveAgentNamesInTitle = (page: Page, width: string) => page.evaluate((width) => {
  const triggers = document.querySelectorAll<HTMLElement>(`[data-composer-width="${width}"] [data-composer-layout="live"] [data-composer-track="agent"] button`)
  return triggers.length > 0 && [...triggers].every((trigger) => {
    const name = trigger.querySelector('[data-slot="text"]')?.textContent?.trim()
    return !!name && (trigger.getAttribute('title') ?? '').includes(name)
  })
}, width)

const boxGeometry = (page: Page) => page.evaluate(() => {
  const column = Number.parseFloat(getComputedStyle(document.body).getPropertyValue('--hd-column'))
  const boxes = [...document.querySelectorAll<HTMLElement>('[data-composer-width]')]
  const widths = Object.fromEntries(boxes.map((box) => {
    const name = box.dataset.composerWidth!
    const expected = name === 'composer' ? column : Number(name)
    return [name, { actual: box.getBoundingClientRect().width, expected }]
  }))
  return {
    widths,
    valid: boxes.length === 4 && Object.values(widths).every(({ actual, expected }) => Math.abs(actual - expected) <= 2),
  }
})

type ComposerWidth = keyof typeof expectedFolds
// `fitted` is the stage before a fold: the permission chip's kind word or the
// spare room a name keeps has gone, and the value still shows (round 23: the
// draft's kind word was never drawn, and folds alone could not say so).
type FoldState = { folded: readonly string[]; tight: readonly string[]; fitted?: readonly string[] }
type FoldLayouts = Record<'draft' | 'live', FoldState>

const foldsMatch = (page: Page, width: ComposerWidth) => page.evaluate(({ width, shapes, slots, expected }) => {
  const folds: FoldLayouts & { overrides?: Record<string, FoldLayouts> } = expected[width]
  return shapes.every((shape) => (['draft', 'live'] as const).every((layout) => {
    const selector = '[data-composer-width="' + width + '"] [data-composer-shape="' + shape + '"] [data-composer-layout="' + layout + '"]'
    const toolbar = document.querySelector<HTMLElement>(selector)
    if (!toolbar) return false
    const shapeFolds = (folds.overrides?.[shape] ?? folds)[layout]
    const expectedFolded = shapeFolds.folded
    const checkedSlots = layout === 'draft' ? slots : slots.filter((slot) => slot !== 'work-in')
    return checkedSlots.every((slot) => {
      const track = toolbar.querySelector<HTMLElement>('[data-composer-track="' + slot + '"]')
      if (!track) return slot === 'mode' && shape === 'Assistant C'
      const shouldFold = expectedFolded.includes(slot as never)
      const shouldTight = shapeFolds.tight.includes(slot as never)
      const shouldFit = shapeFolds.fitted?.includes(slot as never) ?? track.hasAttribute('data-fitted')
      return track.hasAttribute('data-folded') === shouldFold && track.hasAttribute('data-tight') === shouldTight
        && track.hasAttribute('data-fitted') === shouldFit
    })
  }))
}, { width, shapes, slots, expected: expectedFolds })

const toolsDoNotOverflow = (page: Page, width: string, layout: 'draft' | 'live') => page.evaluate(({ width, layout, shapes }) => {
  const tools = [...document.querySelectorAll<HTMLElement>(
    '[data-composer-width="' + width + '"] [data-composer-layout="' + layout + '"]',
  )]
  return tools.length === shapes.length && tools.every((toolbar) => toolbar.scrollWidth <= toolbar.clientWidth)
}, { width, layout, shapes })

const tightGlyphsMeetTarget = (page: Page, width: '360' | '320', layout: 'draft' | 'live') => page.evaluate(({ width, layout, shapes, slots }) => {
  return shapes.every((shape) => {
    const toolbar = document.querySelector<HTMLElement>(
      `[data-composer-width="${width}"] [data-composer-shape="${shape}"] [data-composer-layout="${layout}"]`,
    )
    if (!toolbar) return false
    const requiredSlots = slots.filter((slot) => layout === 'draft' || slot !== 'work-in')
    return requiredSlots.every((slot) => {
      const track = toolbar.querySelector<HTMLElement>(`[data-composer-track="${slot}"]`)
      if (!track) return slot === 'mode' && shape === 'Assistant C'
      const buttons = [...track.querySelectorAll<HTMLButtonElement>('button')]
      if (slot !== 'extension' && buttons.length === 0) return false
      const targetsFit = buttons.every((button) => {
        const bounds = button.getBoundingClientRect()
        return bounds.width >= 24
      })
      if (slot === 'model' && track.hasAttribute('data-folded')) {
        const label = track.querySelector<HTMLElement>('[data-role="row"]')
        const chevron = track.querySelector('svg.lucide-chevron-right')?.getBoundingClientRect()
        const disabled = buttons[0]?.matches('[aria-disabled="true"], :disabled')
        return targetsFit && (label?.clientWidth ?? 0) > 20
          && (disabled || !!chevron && chevron.width >= 11 && chevron.right <= track.getBoundingClientRect().right + 1)
      }
      // A runtime with no mode can keep the ordinary folded state at 360px.
      // Its primary glyph still meets 12px; the visible disclosure is the
      // shared 11px Chevron. Tight controls omit that disclosure entirely.
      const glyphsFit = [...track.querySelectorAll<SVGSVGElement>('svg')].every((glyph, index) =>
        glyph.getBoundingClientRect().width >= (track.hasAttribute('data-tight') || index === 0 ? 12 : 11),
      )
      return targetsFit && glyphsFit
    })
  })
}, { width, layout, shapes, slots })

const contextMarksUnclipped = (page: Page) => page.evaluate(() => {
  const tracks = [...document.querySelectorAll<HTMLElement>('[data-composer-track="context"]')]
  return tracks.length > 0 && tracks.every((track) => {
    const mark = track.querySelector(track.hasAttribute('data-folded') ? 'svg' : '[data-slot="progress-ring"]')
    if (!mark) return false
    const bounds = track.getBoundingClientRect()
    const rect = mark.getBoundingClientRect()
    return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1
  })
})

const extensionCaseMatches = (page: Page) => page.evaluate(() => {
  const toolbars = [...document.querySelectorAll<HTMLElement>('[data-extension-width-case] [data-composer-layout="draft"]')]
  if (toolbars.length !== 2) return { valid: false, overflow: true, positions: [] }
  const positions = toolbars.map((toolbar) => ['more', 'context', 'model', 'send'].map((slot) => {
    const track = toolbar.querySelector<HTMLElement>(`[data-composer-track="${slot}"]`)
    return track ? Math.round(track.getBoundingClientRect().left) : -1
  }))
  return {
    valid: positions[0]?.every((x, index) => x === positions[1]?.[index]) === true,
    overflow: toolbars.some((toolbar) => toolbar.scrollWidth > toolbar.clientWidth),
    positions,
  }
})

// Present or absent, never a value: `data-folded` is written as `folded || undefined`.
const switchCaseModelFolded = async (page: Page) =>
  (await page.locator('[data-layout-switch-case] [data-composer-track="model"]').getAttribute('data-folded')) !== null

const composerWidthFoldIsStable = (page: Page) => page.evaluate(() => {
  const toolbar = document.querySelector<HTMLElement>('[data-composer-width-extension-case] [data-slot="composer-tools"]')
  const more = toolbar?.querySelector<HTMLElement>('[data-composer-track="more"]')
  if (!toolbar || !more) return { moreFolded: false, overflow: true, width: -1 }
  return {
    moreFolded: more.hasAttribute('data-folded'),
    overflow: toolbar.scrollWidth > toolbar.clientWidth,
    width: Math.round(toolbar.getBoundingClientRect().width),
  }
})

test('composer slots keep their order and fit across agent shapes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto('/preview.html?composer-slots&isolate')
  await page.waitForSelector('[data-composer-width="composer"] [data-composer-layout="live"] [data-composer-track="model"]')

  // A new conversation's extra folder chip used to fold the model to a glyph
  // that came back once the conversation started, so the model moved under
  // the pointer between the two (blind test round 8). The folder's name
  // yields instead: the model keeps its words and its place across the switch.
  const switchCase = page.locator('[data-layout-switch-case]')
  // Where the model's picker is drawn: its track may give up spare room in a
  // new conversation, but the picker itself stays at the track's end.
  const modelPlace = () => switchCase.locator('[data-composer-track="model"] button').first().evaluate(node => Math.round(node.getBoundingClientRect().left))
  const switchOverflows = () => switchCase.locator('[data-slot="composer-tools"]').evaluate(node => node.scrollWidth > node.clientWidth)
  await expect.poll(() => switchCaseModelFolded(page)).toBe(false)
  expect(await switchOverflows()).toBe(false)
  const draftModel = await modelPlace()
  await switchCase.locator('[data-layout-switch]').click()
  await expect.poll(() => switchCaseModelFolded(page)).toBe(false)
  expect(await modelPlace()).toBe(draftModel)
  await switchCase.locator('[data-layout-switch]').click()
  await expect.poll(() => switchCaseModelFolded(page)).toBe(false)
  expect(await modelPlace()).toBe(draftModel)
  expect(await switchOverflows()).toBe(false)

  // Pin this mutation fixture between its trailing padding and total padding below the real More fold boundary.
  // The frame foundation changed the track measures; the production fold
  // algorithm and the 18px border-box mutation stay under test unchanged.
  await page.evaluate(() => document.fonts.ready)
  const contentCase = page.locator('[data-composer-width-extension-case]')
  // The full fixture choices fill the supported content-sized tracks.
  // Pin this fixture's folder so an incorrect fold cannot hide in a shortened name.
  // Its name is pinned whole, so the fold counts it whole too.
  await contentCase.locator('[data-composer-track="work-in"]').evaluate(node => {
    (node as HTMLElement).style.flexShrink = '0'
    for (const word of node.querySelectorAll('[data-composer-yields]')) word.removeAttribute('data-composer-yields')
  })
  // Exercise the nominal wide floors as well as content-sized labels. Short
  // values can otherwise conceal an incorrect fold in spare track width.
  const wideTracks = { add:'add', 'work-in':'work-in', agent:'agent', permissions:'permissions-wide', mode:'mode-wide', extension:'extension', more:'more', context:'context-wide', model:'model', send:'send' }
  await page.addStyleTag({ content: Object.entries(wideTracks).map(([track, token]) => `[data-composer-width-extension-case] [data-composer-track="${track}"]:not([data-folded]):not([data-tight]) { min-width:var(--hd-composer-track-${token}); }`).join('\n') })
  let low = 400, high = 1400
  await contentCase.evaluate((node, value) => { (node as HTMLElement).style.width = `${value}px` }, high)
  await expect.poll(async () => (await composerWidthFoldIsStable(page)).moreFolded).toBe(false)
  while (high - low > 1) {
    const width = Math.floor((low + high) / 2)
    await contentCase.evaluate((node, value) => { (node as HTMLElement).style.width = `${value}px` }, width)
    await expect.poll(async () => (await composerWidthFoldIsStable(page)).width).toBe(width)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if ((await composerWidthFoldIsStable(page)).moreFolded) low = width
    else high = width
  }
  const probeOffset = await contentCase.locator('[data-slot="composer-tools"]').evaluate(node => {
    const style = getComputedStyle(node), left = parseFloat(style.paddingLeft), right = parseFloat(style.paddingRight)
    return Math.ceil((left + 2 * right) / 2)
  })
  await contentCase.evaluate((node, value) => { (node as HTMLElement).style.width = `${value}px` }, high - probeOffset)
  await expect.poll(async () => (await composerWidthFoldIsStable(page)).moreFolded).toBe(true)
  const stableBefore = await composerWidthFoldIsStable(page)
  expect(stableBefore).toMatchObject({ moreFolded: true, overflow: false })
  await page.evaluate(() => { document.body.dataset.foldThresholdProbe = 'theme-change' })
  await expect.poll(async () => composerWidthFoldIsStable(page)).toMatchObject({ moreFolded: true, overflow: false })
  const afterBodyMutation = await composerWidthFoldIsStable(page)
  expect(afterBodyMutation.width).toBe(stableBefore.width)
  await page.evaluate(() => { delete document.body.dataset.foldThresholdProbe })

  await page.setViewportSize({ width: 1360, height: 1600 })
  const afterViewportResize = await composerWidthFoldIsStable(page)
  expect(afterViewportResize.width).toBe(stableBefore.width)
  expect(afterViewportResize).toMatchObject({ moreFolded: true, overflow: false })
  await page.setViewportSize({ width: 1440, height: 1600 })

  // Mutation: make the body-attribute path receive a width 18px wider, as if
  // it used the toolbar's border box rather than its content box. That crosses
  // More's measured draft threshold, with the overflow beyond its end padding.
  const contentBoxToolbar = page.locator('[data-composer-width-extension-case] [data-slot="composer-tools"]')
  await contentBoxToolbar.evaluate((node) => {
    const toolbar = node as HTMLElement
    const original = toolbar.getBoundingClientRect.bind(toolbar)
    const style = getComputedStyle(toolbar)
    const padding = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
    Object.defineProperty(toolbar, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        const rect = original()
        return new DOMRect(rect.x, rect.y, rect.width + padding, rect.height)
      },
    })
    document.body.dataset.foldThresholdProbe = 'border-box-mutation'
  })
  await test.info().attach('content-box mutation geometry', { body: JSON.stringify(await contentBoxToolbar.evaluate(node => ({
    client:node.clientWidth,scroll:node.scrollWidth,gap:getComputedStyle(node).columnGap,
    tracks:[...node.querySelectorAll<HTMLElement>('[data-composer-track]')].map(track=>({name:track.dataset.composerTrack,width:track.getBoundingClientRect().width,min:getComputedStyle(track).minWidth,shrink:getComputedStyle(track).flexShrink,folded:track.hasAttribute('data-folded')}))
  })),null,2),contentType:'application/json' })
  await expect.poll(async () => composerWidthFoldIsStable(page)).toMatchObject({ moreFolded: false, overflow: true })
  await contentBoxToolbar.evaluate((node) => {
    delete (node as HTMLElement & { getBoundingClientRect?: () => DOMRect }).getBoundingClientRect
    delete document.body.dataset.foldThresholdProbe
  })
  await expect.poll(async () => composerWidthFoldIsStable(page)).toMatchObject({ moreFolded: true, overflow: false })

  const extensionCase = page.locator('[data-extension-width-case] [data-composer-layout="draft"]').last()
  await expect.poll(async () => extensionCaseMatches(page)).toMatchObject({ valid: true, overflow: false })
  const extensionWindow = page.locator('[data-extension-width-case]')
  await extensionWindow.evaluate(node => { (node as HTMLElement).style.width = '320px' })
  await expect.poll(async () => extensionCaseMatches(page)).toMatchObject({ valid: true, overflow: false })
  const extensionTrack = extensionCase.locator('[data-composer-track="extension"]')
  await extensionTrack.evaluate((node) => { (node as HTMLElement).style.width = 'var(--hd-composer-track-model)' })
  expect(await extensionCaseMatches(page), 'a widened populated Extension must break its aligned, overflow-free layout').toMatchObject({ valid: false, overflow: true })
  await extensionTrack.evaluate((node) => { (node as HTMLElement).style.removeProperty('width') })
  await expect.poll(async () => extensionCaseMatches(page)).toMatchObject({ valid: true, overflow: false })
  await extensionWindow.evaluate(node => { (node as HTMLElement).style.removeProperty('width') })
  await expect.poll(async () => extensionCaseMatches(page)).toMatchObject({ valid: true, overflow: false })

  expect(await boxGeometry(page), 'preview boxes must match their width labels and composer token').toMatchObject({ valid: true })
  const composerToolbar = await page.locator('[data-composer-width="composer"] [data-composer-layout="draft"]').first().boundingBox()
  expect(composerToolbar?.width).toBeGreaterThanOrEqual(713)
  expect(composerToolbar?.width).toBeLessThanOrEqual(736)

  for (const width of ['composer', '560', '360', '320'] as const) {
    expect(await foldsMatch(page, width), 'folds at ' + width + 'px').toBe(true)
    for (const layout of ['draft', 'live'] as const) {
      expect(await aligned(page, width, layout), `${layout} slots at ${width}px`).toMatchObject({ aligned: true })
    }
  }

  for (const width of ['composer', '560', '360', '320'] as const) {
    for (const layout of ['draft', 'live'] as const) {
      expect(await toolsDoNotOverflow(page, width, layout), layout + ' toolbar overflows at ' + width + 'px').toBe(true)
    }
  }

  for (const width of ['360', '320'] as const) {
    for (const layout of ['draft', 'live'] as const) {
      expect(await tightGlyphsMeetTarget(page, width, layout), `${layout} glyphs and targets at ${width}px`).toBe(true)
    }
  }

  const widened = page.locator('[data-composer-width="560"]')
  await widened.evaluate((node) => {
    const box = node as HTMLElement
    box.style.width = '1374px'
    box.style.maxWidth = 'none'
  })
  await expect.poll(async () => foldsMatch(page, '560')).toBe(false)
  await widened.evaluate((node) => {
    const box = node as HTMLElement
    box.style.width = 'var(--hd-composer-slots-preview-narrow)'
    box.style.removeProperty('max-width')
  })
  await expect.poll(async () => foldsMatch(page, '560')).toBe(true)

  const gap = page.locator('[data-composer-width="320"] [data-composer-shape="Assistant A"] [data-composer-layout="draft"] [data-slot="composer-gap"]')
  await gap.evaluate((node) => { (node as HTMLElement).style.minWidth = '120px' })
  expect(await toolsDoNotOverflow(page, '320', 'draft'), 'a minimum width on the flexible gap must cause overflow').toBe(false)
  await gap.evaluate((node) => { (node as HTMLElement).style.removeProperty('min-width') })
  expect(await toolsDoNotOverflow(page, '320', 'draft')).toBe(true)

  const smallGlyph = page.locator('[data-composer-width="320"] [data-composer-shape="Assistant A"] [data-composer-layout="draft"] [data-composer-track="work-in"] svg').first()
  await smallGlyph.evaluate((node) => { (node as SVGSVGElement).style.width = '8px' })
  expect(await tightGlyphsMeetTarget(page, '320', 'draft'), 'an undersized glyph must fail the tight glyph check').toBe(false)
  await smallGlyph.evaluate((node) => { (node as SVGSVGElement).style.removeProperty('width') })
  expect(await tightGlyphsMeetTarget(page, '320', 'draft')).toBe(true)

  const refused = page.locator('[data-composer-width="composer"] [data-composer-shape="Assistant C"] [data-composer-layout="live"] [aria-disabled="true"]')
  await expect(refused.first()).toBeVisible()
  await expect(refused.first()).toHaveAttribute('title', /.+/)
  const emptySlots = page.locator('[data-empty-more-case] [data-composer-layout="draft"]')
  await expect(page.locator('[data-empty-more-case]')).toContainText('More — no options · Extension — no actions · Context — No usage yet')
  await expect(emptySlots.locator('[data-composer-track="more"] button')).toHaveCount(0)
  await expect(emptySlots.locator('[data-composer-track="extension"] button')).toHaveCount(0)
  const emptyUsage = emptySlots.locator('[data-composer-track="context"] button')
  await expect(emptyUsage).toHaveAttribute('aria-label', 'Usage')
  await expect(emptyUsage).toHaveAttribute('title', 'Usage')
  await expect(emptyUsage.locator('[data-slot="progress-ring"]')).toHaveCount(0)
  const emptyCase = page.locator('[data-empty-more-case]')
  await emptyCase.evaluate(node => { node.style.width = 'var(--hd-column)' })
  await expect(emptyUsage.locator('[data-slot="progress-ring"]')).toHaveAttribute('aria-label', 'No usage yet')
  await emptyCase.evaluate(node => { node.style.removeProperty('width') })
  await expect(page.locator('[data-extension-width-case] h3')).toContainText('Extension — empty and populated')
  expect(await labelsUntruncated(page, 'composer', 'live'), 'live labels at the real composer width').toBe(true)
  expect(await liveAgentNamesInTitle(page, 'composer'), 'a live agent name stays whole in its title').toBe(true)
  expect(await contextMarksUnclipped(page), 'context mark must fit its track at every width').toBe(true)

  const contextMutation = page.locator('[data-composer-width="360"] [data-composer-shape="Assistant A"] [data-composer-layout="draft"] [data-composer-track="context"]')
  await contextMutation.evaluate((node) => { (node as HTMLElement).style.width = '8px' })
  expect(await contextMarksUnclipped(page), 'a too narrow context track must fail the mark check').toBe(false)
  await contextMutation.evaluate((node) => { (node as HTMLElement).style.removeProperty('width') })
  expect(await contextMarksUnclipped(page)).toBe(true)

  const alignmentMutation = page.locator('[data-composer-width="composer"] [data-composer-shape="Assistant B"] [data-composer-layout="draft"] [data-composer-track="mode"]')
  await alignmentMutation.evaluate((node) => { (node as HTMLElement).style.width = '240px' })
  expect((await aligned(page, 'composer', 'draft')).aligned, 'width mutation must break the alignment check').toBe(false)
  await alignmentMutation.evaluate((node) => { (node as HTMLElement).style.removeProperty('width') })
  expect((await aligned(page, 'composer', 'draft')).aligned).toBe(true)

  const truncationMutation = page.locator('[data-composer-width="composer"] [data-composer-shape="Assistant A"] [data-composer-layout="live"] [data-composer-track="mode"]')
  await truncationMutation.evaluate((node) => { (node as HTMLElement).style.width = '20px' })
  expect(await labelsUntruncated(page, 'composer', 'live'), 'narrow mode mutation must be caught by the truncation assertion').toBe(false)
  await truncationMutation.evaluate((node) => { (node as HTMLElement).style.removeProperty('width') })
  expect(await labelsUntruncated(page, 'composer', 'live')).toBe(true)
})

// A new conversation with no folder, at the composer widths a 1024, 900 and
// 800px window gives it (125% text on a 1280px window is 1024). "No folder"
// is the word that yields: it used to keep its button whole while the track
// around it shrank, so the agent beside it was drawn over its last letter
// (blind test round 9). Every control keeps to its own box, at every width
// down to the narrowest toolbar, draft and live.
const controlsKeepTheirBoxes = (page: Page, width: number) => page.locator(`[data-no-folder-width="${width}"]`).evaluate(box =>
  [...box.querySelectorAll<HTMLElement>('[data-slot="composer-tools"]')].flatMap((tools) => {
    const problems: string[] = []
    const buttons = [...tools.querySelectorAll<HTMLElement>('button')].filter(button => button.getBoundingClientRect().width > 0)
    buttons.slice(1).forEach((button, index) => {
      const before = buttons[index]!.getBoundingClientRect()
      if (before.right > button.getBoundingClientRect().left + 0.5) problems.push(`${tools.dataset.composerLayout}: "${buttons[index]!.textContent}" runs under "${button.textContent}"`)
    })
    for (const word of tools.querySelectorAll<HTMLElement>('[data-slot="text"]')) {
      const button = word.closest('button')
      if (button && word.getBoundingClientRect().right > button.getBoundingClientRect().right + 0.5) problems.push(`${tools.dataset.composerLayout}: "${word.textContent}" spills its button`)
    }
    if (tools.scrollWidth > tools.clientWidth) problems.push(`${tools.dataset.composerLayout}: toolbar overflows`)
    return problems
  }))

test('a folder-less composer keeps each word inside its own control as it narrows', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto('/preview.html?composer-slots&isolate')
  await page.waitForSelector('[data-no-folder-case] [data-composer-track="model"]')
  await page.evaluate(() => document.fonts.ready)
  const folder = page.locator('[data-no-folder-width="704"] [data-composer-layout="draft"] [data-composer-track="work-in"] button')
  await expect(folder).toContainText('No folder')
  for (const width of [704, 600, 500]) expect(await controlsKeepTheirBoxes(page, width), `${width}px`).toEqual([])

  const box = page.locator('[data-no-folder-width="704"]')
  let shortened = false
  for (let width = 704; width >= 320; width -= 8) {
    await box.evaluate((node, value) => { (node as HTMLElement).style.width = `${value}px` }, width)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    expect(await controlsKeepTheirBoxes(page, 704), `${width}px`).toEqual([])
    shortened ||= await folder.locator('[data-slot="text"]').evaluate(word => word.scrollWidth > word.clientWidth)
  }
  expect(shortened, 'the folder word must have shortened with an ellipsis somewhere in the sweep').toBe(true)
})
