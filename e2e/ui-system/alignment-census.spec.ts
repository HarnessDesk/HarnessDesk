import { cataloguePageCases, PAGE_ITEMS } from './catalogue-sweep'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { expect, test } from '@playwright/test'

import { writeOnceEveryTestPasses } from './write-once'

type Check = 'lead-off-line' | 'trailing-glyph-off-column' | 'header-off-body'
type Census = Record<Check, { count: number; signatures: Record<string, number> }>

const TABLE = fileURLToPath(new URL('../../packages/ui/src/design/alignment-census.json', import.meta.url))
const UPDATE = process.env.UPDATE_ALIGNMENT === '1'
const CHECKS: Check[] = ['lead-off-line', 'trailing-glyph-off-column', 'header-off-body']
const staged = new Map<string, string[]>()

test('sparse compact below ListRow centres its heading within the minimum height', async ({ page }) => {
  await page.goto('/design.html?view=list')
  await page.evaluate(() => document.fonts.ready)
  const row = page.locator('[data-catalog-case="compact-below-sparse"]')
  await expect(row).toHaveCount(1)
  const geometry = await row.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const heading = element.querySelector('[data-slot="list-row-heading"]')!.getBoundingClientRect()
    const style = getComputedStyle(element)
    return { rowHeight: bounds.height, headingHeight: heading.height,
      padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      delta: (heading.top + heading.bottom - bounds.top - bounds.bottom) / 2 }
  })
  expect(geometry.rowHeight - geometry.headingHeight - geometry.padding, JSON.stringify(geometry)).toBeGreaterThan(1)
  expect(Math.abs(geometry.delta), JSON.stringify(geometry)).toBeLessThan(1)
})

for (const theme of ['light', 'dark'] as const) {

  for (const [item0, shape] of (['comparison', 'fix-and-review']).entries()) test(`New Team steps keep their pickers in one column above the drawing in ${theme} [item ${[item0].join('-')}]`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/design.html?view=team-start`)
    await page.getByRole('button', { name: shape === 'comparison' ? 'Side by side' : 'Write and review', exact: true }).click()
    const dialog = page.getByRole('dialog').last()
    await expect(dialog.getByLabel(shape === 'comparison' ? 'What should both try?' : 'What should they do?')).toBeVisible()
    const seats = dialog.locator('section[aria-label="Who does what"] [data-slot="fieldset"] [data-slot="row"]')
    await expect(seats).toHaveCount(2)
    const edges: { left: number; right: number }[] = []
    for (const seat of await seats.all()) {
      await expect(seat).toBeVisible()
      const title = (await seat.locator('[data-slot="row-title"]').locator('..').boundingBox())!
      const control = seat.locator('[data-slot="row-ctl"]')
      await expect(control.getByRole('button', { name: /^Configure / })).toHaveCount(1)
      const box = (await control.boundingBox())!
      expect(Math.abs(title.y + title.height / 2 - box.y - box.height / 2)).toBeLessThanOrEqual(1.5)
      edges.push({ left: box.x, right: box.x + box.width })
    }
    // Both pickers stand in one column, and the drawing under them holds steps, never a second set of pickers.
    expect(Math.abs(edges[0]!.right - edges[1]!.right)).toBeLessThanOrEqual(1)
    const drawing = dialog.locator('[data-slot="flow-drawing"]')
    await expect(drawing.locator('[data-slot="flow-step"]').first()).toBeVisible()
    await expect(drawing.getByRole('button')).toHaveCount(0)
    if (shape === 'comparison') {
      const details = dialog.locator('[data-flow-details]')
      const judge = details.locator('[data-slot="row"]').filter({ has: page.getByRole('button', { name: 'Configure Judge', exact: true, includeHidden: true }) })
      await expect(judge).toHaveCount(1)
      await expect(judge).toBeHidden()
      const disclosure = dialog.getByRole('button', { name: 'Details', exact: true })
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
      await disclosure.click()
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true')
      await expect(judge).toBeVisible()
      await expect(judge.getByText('Optional', { exact: true })).toBeVisible()
      await expect(judge.getByRole('button', { name: 'Configure Judge', exact: true })).toBeVisible()
      await expect(seats.or(judge)).toHaveCount(3)
      // The optional Judge remains a settings row in Details,
      // whose control still centres on its complete copy block.
      const label = (await judge.locator('[data-slot="row-title"]').locator('..').boundingBox())!
      const control = (await judge.locator('[data-slot="row-ctl"]').boundingBox())!
      expect(Math.abs(label.y + label.height / 2 - control.y - control.height / 2)).toBeLessThan(10)
      await expect(judge.getByRole('button', { name: /^Configure / })).toHaveCount(1)
      await expect(judge.getByRole('button', { name: /^Runtime for / })).toHaveCount(0)
    }
    expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false)


  })
}

if (UPDATE) writeOnceEveryTestPasses(test, () => writeFileSync(TABLE, `${JSON.stringify(wholeTable(staged), null, 2)}\n`))

const wholeTable = (observed: Map<string, string[]>): Census => {
  const missing = CHECKS.filter(check => !observed.has(check))
  if (missing.length) throw new Error(`A re-record needs every check; not measured: ${missing.join(', ')}`)
  return Object.fromEntries(CHECKS.map(check => {
    const signatures = Object.fromEntries([...observed.get(check)!].sort().map(signature => [signature, 0]))
    for (const signature of observed.get(check)!) signatures[signature]++
    return [check, { count: Object.values(signatures).reduce((sum, count) => sum + count, 0), signatures }]
  })) as Census
}

const recorded = (): Census => JSON.parse(UPDATE ? JSON.stringify(wholeTable(staged)) : readFileSync(TABLE, 'utf8')) as Census

/** Wait for measured descendant geometry to match across samples, or fail with the unsettled page. */
const settle = async (page: import('@playwright/test').Page, selector = '#root') => page.locator(selector).evaluate(async root => {
  await document.fonts.ready
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  const fingerprint = () => {
    return [root, ...root.querySelectorAll('*')].map(element => {
      const rect = element.getBoundingClientRect()
      const round = (value: number) => Math.round(value * 100) / 100
      return `${element.tagName}:${round(rect.x)},${round(rect.y)},${round(rect.width)},${round(rect.height)}`
    }).join('|')
  }
  const deadline = performance.now() + 4000
  let previous = fingerprint()
  let stableComparisons = 0
  while (performance.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
    await nextFrame()
    const next = fingerprint()
    stableComparisons = next === previous ? stableComparisons + 1 : 0
    previous = next
    if (stableComparisons >= 4) return
  }
  throw new Error(`Alignment census layout did not settle within 4s at ${location.pathname}${location.search}`)
})

/** Measure just the rendered app in one preview frame or one explorer board. */
const measure = async (page: import('@playwright/test').Page, rootSelector: string, pageName: string, stableId: string, title: string) => page.locator(rootSelector).evaluate((root, context) => {
  const hidden = (element: Element): boolean => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.matches('[data-slot="preview-frame-chrome"], [aria-hidden="true"], [hidden], [inert], [data-slot="popover-content"][data-state="closed"], [role="menu"][data-state="closed"]')) return true
      const style = getComputedStyle(node)
      const rect = node.getBoundingClientRect()
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0 || rect.width <= 0 || rect.height <= 0) return true
    }
    return false
  }
  const visibleChildren = (element: Element) => [...element.children].filter(child => !hidden(child))
  const hasIcon = (element: Element) => !!element.querySelector('svg, img')
  const hasText = (element: Element) => (element.textContent ?? '').trim().length > 0
  const visibleLineCount = (element: Element) => {
    const tops: number[] = []
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!node.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      tops.push(...[...range.getClientRects()]
        .filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => rect.top))
    }
    return tops.sort((a, b) => a - b)
      .filter((top, index, sorted) => sorted.findIndex(candidate => Math.abs(candidate - top) < 1) === index).length
  }
  const firstTextLine = (element: Element) => {
    // A range over nested block content can return its full container bounds,
    // not a line fragment; compare leads with the first visible text node's first fragment.
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (!node.textContent?.trim() || (node.parentElement && hidden(node.parentElement))) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rect = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0)
      if (rect) return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    }
    return null
  }
  const firstLine = (element: Element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const rect = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0)
    return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null
  }
  const boxSurface = (element: Element) => {
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    const painted = style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent'
    const bordered = ['Top', 'Right', 'Bottom', 'Left'].some(side => {
      const width = parseFloat(style[`border${side}Width` as 'borderTopWidth'])
      return width > 0 && style[`border${side}Style` as 'borderTopStyle'] !== 'none'
    })
    const shadowed = style.boxShadow !== 'none' && style.boxShadow.includes('inset')
    // Some surfaces are defined by their inset even when their visible edge
    // is painted by an overlay ancestor, so parts can mark that geometry.
    return element.hasAttribute('data-surface') || (rect.width >= 120 && (painted || bordered || shadowed))
  }
  // A button's words usually sit inside its own inset or centred in its box,
  // so they are not the body's column. A button whose words start on its own
  // edge, such as a name that discloses what was asked, puts them exactly
  // where plain text would be: they are.
  const insetButton = (button: Element | null) => {
    if (!button) return false
    const line = firstTextLine(button)
    return !line || Math.abs(line.left - button.getBoundingClientRect().left) >= 1
  }
  const firstBodyColumn = (element: Element, iconTab: boolean) => {
    const candidates = [element, ...element.querySelectorAll('*')].filter(candidate =>
      !candidate.closest('[data-slot="alert"]') && (
        candidate.matches('[data-slot="search"] input, [data-slot="list-row-title"], [data-slot="tabs-trigger"], [data-slot="approval-code"]') ||
        (hasText(candidate) && !insetButton(candidate.closest('button')) && !candidate.querySelector('button, [data-slot="alert"], [data-slot="approval-code"], [data-slot="search"] input'))
      ))
    for (const candidate of candidates) {
      if (hidden(candidate)) continue
      if (candidate instanceof HTMLInputElement && (candidate.value || candidate.placeholder)) {
        // A bare bar label uses the search's lead; an icon tab shares its words.
        const lead = candidate.closest('[data-slot="search"]')?.querySelector('svg')
        if (!iconTab && lead && lead.getBoundingClientRect().width > 0 && getComputedStyle(lead).visibility !== 'hidden') return lead.getBoundingClientRect().left
        const style = getComputedStyle(candidate)
        return candidate.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
      }
      // Approval code owns a second inset; the card label shares its outer edge.
      if (candidate.matches('[data-slot="approval-code"]')) return candidate.getBoundingClientRect().left
      const line = firstTextLine(candidate)
      if (line) return line.left
    }
    return null
  }
  const descriptors = (element: Element) => {
    const parts: string[] = []
    for (let node: Element | null = element; node && node !== root.parentElement && parts.length < 5; node = node.parentElement) {
      const slot = node.getAttribute('data-slot')
      const classes = [...node.classList]
        .filter(name => /(?:__|_module_)/.test(name))
        .map(name => name.replace(/^.*module_/, '').replace(/__[a-z0-9_-]{5,}$/i, '').replace(/_[a-z0-9]{6,}$/i, ''))
        .filter(Boolean)
      const descriptor = slot ? `[${slot}]` : classes.length ? `.${classes.slice(0, 2).join('.')}` : node.tagName.toLowerCase()
      if (parts.at(-1) !== descriptor) parts.push(descriptor)
    }
    return parts.reverse().join(' > ')
  }
  const signature = (kind: Check, element: Element) => {
    const testId = element.closest('[data-testid]')?.getAttribute('data-testid')
    const key = `${context.page} / ${context.id} / ${kind} / ${testId ? `[data-testid=${testId}]` : descriptors(element)}`
    const edge = element.getBoundingClientRect()
    const ancestry: string[] = []
    for (let node: Element | null = element; node && node !== root.parentElement && ancestry.length < 5; node = node.parentElement) {
      const style = getComputedStyle(node), rect = node.getBoundingClientRect()
      ancestry.push(`${node.getAttribute('data-slot') ?? node.tagName} ${node.getAttribute('aria-label') ?? node.getAttribute('title') ?? ''} x=${rect.left},right=${rect.right},padding=${style.paddingLeft}/${style.paddingRight}`)
    }
    diagnostics[key] = `${context.title}: ${element.getAttribute('aria-label') ?? element.getAttribute('title') ?? element.tagName} (${edge.left}..${edge.right}) ${ancestry.join(' > ')}`
    return key
  }
  const found: Record<Check, Map<string, Set<Element>>> = {
    'lead-off-line': new Map(),
    'trailing-glyph-off-column': new Map(),
    'header-off-body': new Map(),
  }
  const diagnostics: Record<string, string> = {}
  const geometry: unknown[] = []
  const record = (kind: Check, element: Element) => {
    const key = signature(kind, element)
    const instances = found[kind].get(key) ?? new Set<Element>()
    instances.add(element)
    found[kind].set(key, instances)
  }
  const elements = [root, ...root.querySelectorAll('*')].filter(element =>
    !hidden(element) && !element.closest('[data-slot="preview-frame-chrome"]') &&
    !(element.parentElement === root && ['H1', 'P'].includes(element.tagName)))

  for (const row of elements) {
    const style = getComputedStyle(row)
    if (style.display !== 'flex' || style.flexDirection !== 'row') continue
    const children = visibleChildren(row)
    if (children.length < 2) continue
    const lead = children[0]!
    const text = children[1]!
    const leadRect = lead.getBoundingClientRect()
    const line = firstTextLine(text)
    const iconLike = (lead.tagName.toLowerCase() === 'svg' || lead.tagName.toLowerCase() === 'img' ||
      (leadRect.width <= 40 && leadRect.height <= 40 && hasIcon(lead) && !hasText(lead)))
    // A surface child is its own panel, not this row's text column.
    if (iconLike && hasText(text) && !boxSurface(text) && line && line.left >= leadRect.left && line.left - leadRect.right < row.getBoundingClientRect().width) {
      // Tables, default/small lists and settings centre on the whole row.
      // A below-layout list instead centres on its explicit heading.
      // A bar notice's message row centres its tile on the whole of its copy (rule C in docs/design.md).
      // Other compositions still answer to their first text line.
      const listHeading = row.matches('[data-slot="list-row-heading"]') && row.parentElement?.matches('[data-slot="list-row"][data-subtitle-layout="below"]')
      const familyRow = row.matches('[data-slot="list-row"]') || listHeading || lead.matches('[data-slot="row-mark"], [data-slot="row-face"], [data-slot="row-choice-mark"], [data-slot="table-cell-lead"]')
      const barNotice = row.matches('[data-slot="notice-message"]') && lead.matches('[data-slot="notice-lead"]')
      const target = familyRow ? row.getBoundingClientRect() : barNotice ? text.getBoundingClientRect() : line
      const delta = Math.abs((leadRect.top + leadRect.bottom) / 2 - (target.top + target.bottom) / 2)
      const rowStyle = getComputedStyle(row)
      const firstLineAligned = rowStyle.alignItems === 'flex-start' || rowStyle.alignItems === 'start'
      // #1009 allows a horizontal Attachment thumbnail and the Plans account mark to centre beside fixed title + meta lines.
      // Only the named row family uses row-centre geometry; a two-line shape alone is not an exemption.
      const centeredMetaPattern = row.matches('[data-slot="attachment"][data-orientation="horizontal"]') || !!row.closest('[data-slot="plans-table"]')
      const centeredTwoLineLead = centeredMetaPattern && visibleLineCount(text) <= 2
      if (delta >= 1.5 && (familyRow || barNotice || firstLineAligned || !centeredTwoLineLead)) record('lead-off-line', lead)
    }
  }

  for (const button of elements.filter(element => element.tagName.toLowerCase() === 'button')) {
    if (hasText(button) || !button.querySelector('svg') || [...button.children].some(child => child.tagName.toLowerCase() !== 'svg')) continue
    const chipRemove = button.parentElement?.matches('[data-slot="composer-chip"]') ?? false
    let row: Element | null = button.parentElement
    while (row && row !== root && !chipRemove && !(getComputedStyle(row).display === 'flex' && getComputedStyle(row).flexDirection === 'row')) row = row.parentElement
    if (!row || row === root || row.closest('[data-slot$="bar"], [role="toolbar"]')) continue
    const controls = [...row.querySelectorAll('button, input, select, [role="button"], [data-slot$="ctl"]')].filter(control => !hidden(control))
    if (controls.at(-1) !== button) continue
    let branch: Element = button
    while (branch.parentElement && branch.parentElement !== row) branch = branch.parentElement
    if (!visibleChildren(row).slice(0, visibleChildren(row).indexOf(branch)).some(hasText)) continue
    // A chip hugs its label. Its removal target sits inside the chip edge, with
    // the glyph centred in that target, even when the glyph has no visible box.
    let surface: Element | null = button.parentElement
    // A Row owns its inset even when its container draws the visible card edge.
    while (surface && surface !== root && !chipRemove && !surface.matches('[data-slot="row"]') && !boxSurface(surface)) surface = surface.parentElement
    if (!surface || surface === root) continue
    // The last control of an inner group is not the end of the line when its
    // surface puts another one after it: a tab strip's + before the pane's ⋯.
    const own = button.getBoundingClientRect()
    if ([...surface.querySelectorAll('button')].some(other => {
      if (row.contains(other) || hidden(other)) return false
      const box = other.getBoundingClientRect()
      return box.left >= own.right && box.top < own.bottom && box.bottom > own.top
    })) continue
    const surfaceRect = surface.getBoundingClientRect()
    const surfaceStyle = getComputedStyle(surface)
    const buttonRect = button.getBoundingClientRect()
    const buttonStyle = getComputedStyle(button)
    const visibleColor = (color: string) => {
      if (color === 'transparent') return false
      const alpha = color.match(/,\s*([\d.]+)\s*\)$/)
      return !alpha || Number(alpha[1]) > 0
    }
    const visibleBorder = ['Top', 'Right', 'Bottom', 'Left'].some(side => {
      const width = parseFloat(buttonStyle[`border${side}Width` as 'borderTopWidth'])
      const style = buttonStyle[`border${side}Style` as 'borderTopStyle']
      const color = buttonStyle[`border${side}Color` as 'borderTopColor']
      return width > 0 && style !== 'none' && visibleColor(color)
    })
    const visibleFill = visibleColor(buttonStyle.backgroundColor)
    const visibleBox = visibleBorder || visibleFill
    // A strip over the message box ends nearer its edge than it begins, by the room a button has round its
    // glyph (ComposerStrip): a glyph with no box ends as far from that edge as the line's mark begins from the other.
    const mirrored = !visibleBox && surface.matches('[data-strip]')
    // A note there is one more line of that stack. Its mark stands in a tile, which begins nearer the edge; its end is the strips'.
    const note = !visibleBox && surface.matches('[data-slot="composer-notice"]')
    const rightInset = note ? parseFloat(surfaceStyle.getPropertyValue('--hd-space-4'))
      : mirrored ? parseFloat(surfaceStyle.paddingLeft) + parseFloat(surfaceStyle.borderLeftWidth)
      : parseFloat(surfaceStyle.paddingRight) + parseFloat(surfaceStyle.borderRightWidth)
    const columnRight = surfaceRect.right - rightInset
    const glyph = button.querySelector('svg')!.getBoundingClientRect()
    // docs/design.md, “What the engine checks”: trailing actions align to the surface text column.
    // A visible border/fill makes the button box its edge; a ghost button has no visible box, so align its glyph.
    const trailingEdge = visibleBox || chipRemove ? buttonRect.right : glyph.right
    if (Math.abs(columnRight - trailingEdge) >= 2 && surfaceRect.right - buttonRect.right <= 48) {
      geometry.push({
        check: 'trailing-glyph-off-column', target: descriptors(button),
        label: button.getAttribute('aria-label') ?? button.getAttribute('title'),
        surface: descriptors(surface), row: descriptors(row), columnRight, trailingEdge,
        surfaceRight: surfaceRect.right, buttonRight: buttonRect.right, glyphRight: glyph.right,
        rightInset, visibleBox, html: button.outerHTML
      })
      record('trailing-glyph-off-column', button)
    }
  }

  for (const surface of elements.filter(boxSurface)) {
    const children = visibleChildren(surface)
    if (children.length < 2) continue
    const header = children[0]!
    // Row and list names/facts describe entries, not a surface. The first entry
    // must not be promoted to a header just because its slot ends in "title".
    const headingSelector = 'h1, h2, h3, [data-slot$="title"]:not([data-slot="row-title"], [data-slot="list-row-title"], [data-slot="list-row-subtitle"]), [data-slot="section-name"]'
    const headerish = header.matches(`header, ${headingSelector}`) || !!header.querySelector(headingSelector)
    if (!headerish) continue
    // Start at the heading's first text glyph so a decorative mark before it is not measured as the heading.
    // In a shell the bar stands in a region of its own, which is then the surface's first child.
    const frameBar = header.getAttribute('data-content-inset') === 'frame' ? header
      : header.getAttribute('data-frame-region') === 'top' ? header.querySelector('[data-content-inset="frame"]') : null
    const frameTitle = frameBar?.querySelector('[data-topbar-title], [data-bar-name]') ?? null
    const heading = frameTitle ?? (header.matches(headingSelector) ? header : header.querySelector(headingSelector) ?? header)
    // A request's card is a surface of its own, and measured as one. Its title names the card,
    // not the dock it stands in over the message box.
    const card = heading.closest('[data-slot="approval-card"]')
    if (card && card !== surface && surface.contains(card)) continue
    const headerText = firstTextLine(heading)
    let bodyLeft: number | null = null
    for (const child of children.slice(1)) {
      const rows = child.matches('[data-slot="rows"]') ? child : child.querySelector('[data-slot="rows"]')
      if (rows) {
        const firstRow = visibleChildren(rows)
          .map(element => element.matches('[data-slot="row-folding"]')
            ? visibleChildren(element).find(opener => opener.matches('button')) ?? null
            : element)
          .find(element => element?.matches('[data-slot="row"], button'))
        if (firstRow) {
          const mark = firstRow.querySelector('[data-slot="row-mark"]')
          const markRect = mark && !hidden(mark) ? mark.getBoundingClientRect() : null
          const textLine = firstTextLine(firstRow)
          // docs/design.md, “Where a label lands”: a SectionHead over Rows shares the first row's lead,
          // which is its mark when present and otherwise its first text glyph; bar/column labels share text columns.
          bodyLeft = markRect?.left ?? textLine?.left ?? null
        }
        if (bodyLeft !== null) break
      }
      // Input text and navigation labels can define the first body column;
      // a later status chip must not displace them merely because they are controls.
      bodyLeft = firstBodyColumn(child, !!header.querySelector('[data-slot="dock-panel-tab"] > svg'))
      if (bodyLeft !== null) break
    }
    // A page toolbar names the outer PaneColumn, not a card's inner text or
    // a centred date inside it. Its declared gutter remains a measured edge:
    // moving the heading still fails the same comparison below.
    if (header.getAttribute('data-content-inset') === 'page') {
      const style = getComputedStyle(surface)
      bodyLeft = surface.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) +
        parseFloat(style.getPropertyValue('--hd-space-6'))
    }
    // TopBar heads the page under it: its name starts where the page's words
    // do, on the gutter or in a very wide window on the page's own edge, and a state stands in
    // the margin before it. With the sidebar's controls in front, the name
    // follows them, then its state. Measure that declared edge, so a
    // translated title still fails rather than comparing it with nested prose.
    if (frameBar && frameTitle) {
      const style = getComputedStyle(frameBar), box = frameBar.getBoundingClientRect()
      const token = (name: string) => parseFloat(style.getPropertyValue(name))
      const gap = token('--hd-bar-gap')
      const lead = frameBar.querySelector('[data-topbar="lead"]')
      const controls = lead && !hidden(lead) && [...lead.querySelectorAll('button')].some(button => !hidden(button))
      if (controls) {
        bodyLeft = box.left + parseFloat(style.borderLeftWidth) + token('--hd-bar-pad') + lead.getBoundingClientRect().width + gap
        const state = frameBar.querySelector('[data-topbar="state"]')
        if (state && !hidden(state)) bodyLeft += state.getBoundingClientRect().width + gap
      } else {
        const measure = { wide: '--hd-page-wide' }[frameTitle.getAttribute('data-measure') ?? '']
        bodyLeft = box.left + Math.max(token('--hd-page-gutter'), measure ? (box.width - token(measure)) / 2 : 0)
      }
      const trigger = frameTitle.querySelector('[data-slot="popover-trigger"]')
      if (trigger) {
        const control = getComputedStyle(trigger)
        bodyLeft += parseFloat(getComputedStyle(frameTitle).marginLeft) + parseFloat(control.paddingLeft) + parseFloat(control.borderLeftWidth)
      }
    }
    // Corner rows spend a layout inset for native window controls. Compare
    // from their ordinary padding edge, retaining any additional glyph offset.
    let cornerShift = 0
    if (header.matches('[data-corner], [data-slot="dock-panel-bar"]') &&
      parseFloat(getComputedStyle(header).getPropertyValue('--titlebar-inset')) > 0) {
      const element = header as HTMLElement
      const padding = parseFloat(getComputedStyle(element).paddingLeft)
      const previous = element.style.getPropertyValue('--titlebar-inset')
      const priority = element.style.getPropertyPriority('--titlebar-inset')
      try {
        element.style.setProperty('--titlebar-inset', '0px')
        cornerShift = Math.max(0, padding - parseFloat(getComputedStyle(element).paddingLeft))
      } finally {
        if (previous) element.style.setProperty('--titlebar-inset', previous, priority)
        else element.style.removeProperty('--titlebar-inset')
      }
    }
    if (headerText && bodyLeft !== null && Math.abs(headerText.left - cornerShift - bodyLeft) >= 2) {
      geometry.push({
        check: 'header-off-body', target: descriptors(header),
        heading: heading.textContent, surface: descriptors(surface), headingLeft: headerText.left,
        bodyLeft, cornerShift, html: header.outerHTML
      })
      record('header-off-body', header)
    }
  }

  const findings = Object.fromEntries((Object.keys(found) as Check[]).map(check => [
    check,
    [...found[check]].flatMap(([key, instances]) => Array.from(instances, () => key)).sort(),
  ])) as Record<Check, string[]>
  return { findings, diagnostics, geometry }
}, { page: pageName, id: stableId, title })

cataloguePageCases('the rendered frames and boards hold the alignment census ceiling', getPage => {
  const all: Record<Check, string[]> = { 'lead-off-line': [], 'trailing-glyph-off-column': [], 'header-off-body': [] }
  const diagnostics = new Map<string, string>()
  for (const frame of PAGE_ITEMS.frames) test(`alignment census preview: ${frame.id}`, async () => {
    const page = getPage()
    if (new URL(page.url()).pathname !== '/preview.html') { await page.goto('/preview.html'); await settle(page) }
    const frames = await page.locator('#root > div > section').evaluateAll(nodes => nodes.filter(section => section.querySelector(':scope > h2') && section.querySelector(':scope > div')).map(section => ({ selector: `[data-frame-id="${section.getAttribute('data-frame-id')}"] > div`, id: section.getAttribute('data-frame-id'), title: section.querySelector(':scope > h2')?.textContent?.trim() || `Frame ${section.getAttribute('data-frame-id')}` })))
    expect(frames.length, 'preview.html exposes its default frames without opening dials').toBeGreaterThan(10)
    for (const frame of frames) expect(frame.id, 'each preview Frame has a stable data-frame-id').toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    expect(frames, 'preview.html draws other frames than preview-page-items.json lists; see the "preview-page-items.json lists" test').toEqual(PAGE_ITEMS.frames)
    const observed = await measure(page, frame.selector, 'preview.html', frame.id, frame.title)
    for (const [signature, title] of Object.entries(observed.diagnostics)) diagnostics.set(signature, title)
    for (const check of CHECKS) all[check].push(...observed.findings[check])
  })
  test('alignment census: mixed marked row-fold journey', async () => {
    const page = getPage();
    await page.goto('/design.html?view=row')
    await settle(page)
    const rowFoldCase = page.locator('[data-catalog-case="row-fold"][data-slot="rows"]')
    await expect(rowFoldCase.locator('[data-slot="row-folding"] > button [data-slot="row-mark"]'),
      'the first folding row is marked').toHaveCount(1)
    await rowFoldCase.locator('[aria-label$="accounts under Codex"]').click()
    const revealedPlainRow = rowFoldCase.locator('[data-slot="row-folding"] + button')
    await expect(revealedPlainRow,
      'the folding opener reveals the following row').toHaveCount(1)
    await expect(revealedPlainRow.locator('[data-slot="row-mark"]'),
      'the revealed following row is unmarked').toHaveCount(0)
  })
  for (const [index, label] of PAGE_ITEMS.boards.entries()) test(`alignment census board: ${label}`, async () => {
    const page = getPage()
    if (new URL(page.url()).pathname !== '/design.html') { await page.goto('/design.html'); await settle(page) }
    const nav = page.getByRole('navigation').filter({ has: page.getByText('Design system', { exact: true }) }).locator(':scope > button'), boardCount = await nav.count()
    expect(boardCount, 'design.html exposes boards through its own navigation').toBeGreaterThan(10)
    expect((await nav.allTextContents()).map(text => text.replace(/\s+/g, ' ').trim())).toEqual(PAGE_ITEMS.boards)
    const item = nav.nth(index)
    const title = (await item.innerText()).replace(/\s+/g, ' ').trim()
    await item.click()
    await page.locator('main h1').first().waitFor({ state: 'visible' })
    await settle(page)
    const actualTitle = (await page.locator('main h1').first().innerText()).replace(/\s+/g, ' ').trim()
    expect(actualTitle, `the ${title} navigation item opened its own board`).toBe(
      title === 'Foundation' ? 'Tokens' : title === 'Manifest' ? 'Coverage' : title,
    )
    await page.getByText('Mounting the screen…').waitFor({ state: 'hidden' })
    // Boards can contain their own main/rail composition; the explorer's
    // registry marker owns the measured board regardless of nested layout.
    const boardRoot = page.locator('[data-alignment-board-id]')
    await expect(boardRoot, 'the explorer exposes one canonical board root').toHaveCount(1)
    const stableId = await boardRoot.evaluate(element => {
      element.setAttribute('data-alignment-measure-root', '')
      return element.getAttribute('data-alignment-board-id')
    })
    expect(stableId, 'each explorer board exposes its registry id').toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    const observed = await measure(page, '[data-alignment-measure-root]', 'design.html', stableId!, actualTitle)
    for (const [signature, title] of Object.entries(observed.diagnostics)) diagnostics.set(signature, title)
    for (const check of CHECKS) all[check].push(...observed.findings[check])
  })
  test.afterAll(async ({ }, testInfo) => {
    if (UPDATE) {
      staged.clear()
      for (const check of CHECKS) staged.set(check, all[check])
      testInfo.annotations.push({ type: 'measured', description: CHECKS.map(check => `${check}: ${all[check].length} occurrences`).join(', ') })
      return
    }
    const table = recorded()
    const differences = CHECKS.flatMap(check => {
      const actual = Object.fromEntries([...new Set(all[check])].sort().map(signature => [signature, 0])) as Record<string, number>
      for (const signature of all[check]) actual[signature]++
      const expected = table[check]?.signatures ?? {}
      const newOnes = Object.entries(actual).filter(([signature, count]) => count > (expected[signature] ?? 0))
        .map(([signature, count]) => `${check}: multiplicity rose ${expected[signature] ?? 0} → ${count} — ${diagnostics.get(signature) ?? 'visible title unavailable'}\n  ${signature}`)
      const fixed = Object.entries(expected).filter(([signature, count]) => (actual[signature] ?? 0) < count)
        .map(([signature, count]) => `${check}: fixed — re-record to lower the ceiling (${count} → ${actual[signature] ?? 0}) — ${diagnostics.get(signature) ?? 'visible title unavailable'}\n  ${signature}`)
      const countError = table[check]?.count !== Object.values(expected).reduce((sum, count) => sum + count, 0)
        ? [`${check}: recorded total ${table[check]?.count} does not match signature multiplicity ${Object.values(expected).reduce((sum, count) => sum + count, 0)}`] : []
      return [...newOnes, ...fixed, ...countError]
    })
    for (const check of Object.keys(table)) if (!CHECKS.includes(check as Check)) differences.push(`${check}: recorded but no longer measured`)
    await testInfo.attach('alignment-census', { body: JSON.stringify(all, null, 2), contentType: 'application/json' })
    expect(differences.join('\n\n') || 'every recorded signature is still present and no new ones appeared').toBe('every recorded signature is still present and no new ones appeared')
  })
})

for (const [name, lead, place, title] of [
  ['the page gutter', '', 'margin-left:16px', '<div data-topbar-title>Room</div>'],
  ["a very wide page's edge", '', 'margin-left:42px', '<span data-bar-name data-measure="wide"><b>Teams</b></span>'],
  ["the sidebar's controls", '<button style="all:unset;display:block;width:24px;height:24px"></button>', 'margin-left:8px', '<div data-topbar-title>Room</div>'],
  ['its state after the controls', '<button style="all:unset;display:block;width:24px;height:24px"></button>', 'margin-left:8px', '<div data-topbar="state" style="width:8px;height:8px;background:red"></div><div data-topbar-title>Room</div>'],
] as const) test(`a frame title starts at ${name} and still detects a translated title`, async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="width:400px">
    <header data-content-inset="frame" style="--hd-bar-pad:8px;--hd-bar-gap:8px;--hd-page-gutter:24px;--hd-page-wide:300px;padding-left:8px;display:flex">
      <div data-topbar="lead">${lead}</div>
      <div data-topbar="place" style="display:flex;gap:8px;${place}">${title}</div>
    </header><p style="margin-left:90px">A centred fact of the page's own</p></section></main>`)
  const read = () => measure(page, '#root', 'fixture', 'frame-title', 'Frame title')
  expect((await read()).findings['header-off-body']).toEqual([])
  await page.locator('[data-topbar-title], [data-bar-name]').evaluate(element => { Object.assign((element as HTMLElement).style, { display: 'block', transform: 'translateX(4px)' }) })
  expect((await read()).findings['header-off-body']).toHaveLength(1)
})

test('the words of a button with no inset are the body column, a padded button\'s are not', async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="width:400px">
    <header style="display:flex"><h2 style="margin:0 0 0 20px">Started 2</h2></header>
    <ul style="margin:0;padding:0;list-style:none"><li style="display:flex"><button style="all:unset;margin-left:20px">Trace the retry</button><span style="margin-left:auto">1m 52s</span></li></ul>
  </section></main>`)
  const read = () => measure(page, '#root', 'fixture', 'padless-button', 'Padless button')
  expect((await read()).findings['header-off-body']).toEqual([])
  await page.locator('button').evaluate(element => { (element as HTMLElement).style.margin = '0'; (element as HTMLElement).style.paddingLeft = '20px' })
  expect((await read()).findings['header-off-body']).toHaveLength(1)
  // A padless button that centres its words in a wider box is not a column either.
  await page.locator('button').evaluate(element => { Object.assign((element as HTMLElement).style, { paddingLeft: '0', display: 'inline-flex', justifyContent: 'center', width: '200px' }) })
  expect((await read()).findings['header-off-body']).toHaveLength(1)
})

test('a corner inset adjusts the header reference without hiding a real offset', async ({ page }) => {
  await page.setContent(`<main id="root">
    <section data-surface style="width:400px; --titlebar-inset:80px">
      <header data-corner style="padding-left:max(16px, var(--titlebar-inset))"><h2>Corner header</h2></header>
      <div style="padding-left:16px">Body column</div>
    </section>
  </main>`)
  const read = () => measure(page, '#root', 'fixture', 'corner', 'Corner fixture')
  expect((await read()).findings['header-off-body']).toEqual([])
  await page.locator('h2').evaluate(element => { (element as HTMLElement).style.marginLeft = '8px' })
  expect((await read()).findings['header-off-body']).toHaveLength(1)
  await page.locator('h2').evaluate(element => { (element as HTMLElement).style.marginLeft = '0px' })
  await page.locator('header').evaluate(element => element.removeAttribute('data-corner'))
  expect((await read()).findings['header-off-body']).toHaveLength(1)
})

test('a page toolbar follows the pane gutter while its cards and centred facts keep their own columns', async ({ page }) => {
  await page.setContent(`<div id="page" style="background:white;width:600px;--hd-space-6:24px">
    <header data-content-inset="page" style="padding-left:var(--hd-space-6)"><h2>Team</h2></header>
    <div style="padding:24px"><div style="padding:13px;border:1px solid"><p>Run facts</p></div><p style="text-align:center">Wednesday</p></div>
  </div>`)
  const read = () => measure(page, '#page', 'fixture', 'page-toolbar', 'Page toolbar')
  expect((await read()).findings['header-off-body']).toEqual([])
  await page.locator('header').evaluate(element => { element.style.paddingLeft = '36px' })
  expect((await read()).findings['header-off-body']).toHaveLength(1)
})

test('a composer chip aligns its removal target to its own inset', async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="width:260px;padding:12px">
    <span data-slot="composer-chip" style="display:inline-flex;align-items:center;gap:4px;background:#eee;padding:0 2px 0 8px">
      <button style="width:120px">Read the attachment</button>
      <button aria-label="Remove attachment" style="display:grid;place-items:center;width:16px;height:16px;padding:0;border:0;background:transparent"><svg width="12" height="12"></svg></button>
    </span>
  </section></main>`)
  const read = () => measure(page, '#root', 'fixture', 'composer-chip', 'Composer chip')
  expect((await read()).findings['trailing-glyph-off-column']).toEqual([])
  await page.getByRole('button', { name: 'Remove attachment' }).evaluate(button => {
    button.style.transform = 'translateX(-4px)'
  })
  expect((await read()).findings['trailing-glyph-off-column']).toHaveLength(1)
})

test('a strip over the box ends its bare glyph as far in as its words begin, and a boxed button on its inset', async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="width:400px"><div data-strip style="display:flex;align-items:center;height:36px;padding:0 10px 0 16px;background:#eee">
    <span style="flex:1">A standing goal</span>
    <button aria-label="Clear goal" style="display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;background:transparent"><svg width="12" height="12"></svg></button>
  </div></section></main>`)
  const read = async () => (await measure(page, '#root', 'fixture', 'strip', 'Strip')).findings['trailing-glyph-off-column']
  const clear = page.getByRole('button', { name: 'Clear goal' })
  expect(await read()).toEqual([])
  await clear.evaluate(button => { button.style.transform = 'translateX(4px)' })
  expect(await read()).toHaveLength(1)
  await clear.evaluate(button => { button.style.transform = 'translateX(-4px)' })
  expect(await read()).toHaveLength(1)
  // A button with a ground of its own is seen to its edge, and ends where the strip says.
  await clear.evaluate(button => { button.style.transform = ''; button.style.background = 'rgb(200, 200, 200)' })
  expect(await read()).toEqual([])
  await clear.evaluate(button => { button.style.transform = 'translateX(-6px)' })
  expect(await read()).toHaveLength(1)
  // Any other surface keeps its own end inset.
  await clear.evaluate(button => { button.style.transform = ''; button.style.background = 'transparent'; button.parentElement!.removeAttribute('data-strip') })
  expect(await read()).toHaveLength(1)
})

test('a note over the box ends its bare glyph where the strips end theirs', async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="width:400px"><div data-slot="composer-notice" style="--hd-space-4:16px;display:flex;align-items:center;height:36px;padding:0 10px 0 12px;background:#eee">
    <span style="flex:1">A connection was lost</span>
    <button aria-label="Dismiss" style="display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;background:transparent"><svg width="12" height="12"></svg></button>
  </div></section></main>`)
  const read = async () => (await measure(page, '#root', 'fixture', 'note', 'Note')).findings['trailing-glyph-off-column']
  expect(await read()).toEqual([])
  await page.getByRole('button', { name: 'Dismiss' }).evaluate(button => { button.style.transform = 'translateX(5px)' })
  expect(await read()).toHaveLength(1)
})

test("a request's title answers to its own card, not to the box under it", async ({ page }) => {
  await page.setContent(`<main id="root"><div data-slot="conversation-dock" style="width:400px;background:white">
    <div style="padding:0 24px"><section data-slot="approval-card" style="border:1px solid;padding:16px"><h2 style="margin:0">Run this command?</h2><p style="margin:0">Check the checkout before continuing.</p></section></div>
    <div style="padding:0 32px"><p style="margin:0">Type a reply</p></div>
  </div></main>`)
  const read = async () => (await measure(page, '#root', 'fixture', 'request', 'Request')).findings['header-off-body']
  expect(await read()).toEqual([])
  await page.locator('h2').evaluate(element => { element.style.marginLeft = '8px' })
  expect(await read()).toHaveLength(1)
})

test('an inner group ends the line only when no control follows it', async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="display:flex;align-items:center;width:260px;background:#eee">
    <div style="display:flex;flex:1"><span style="flex:1">Page</span>
      <button aria-label="New tab" style="display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;background:transparent"><svg width="16" height="16"></svg></button></div>
    <button id="more" aria-label="More" style="display:grid;place-items:center;width:28px;height:28px;margin-right:-6px;padding:0;border:0;background:transparent"><svg width="16" height="16"></svg></button>
  </section></main>`)
  const read = () => measure(page, '#root', 'fixture', 'inner-group', 'Inner group')
  expect((await read()).findings['trailing-glyph-off-column']).toEqual([])
  await page.locator('#more').evaluate(button => button.remove())
  expect((await read()).findings['trailing-glyph-off-column']).toHaveLength(1)
})

/**
 * The census, glyph-centring and coverage sweeps make one test per frame and
 * board listed in preview-page-items.json, so a frame drawn on preview.html
 * but missing there is never measured, and every per-frame test fails with a
 * bare list diff. This names what changed and how to re-record the list.
 */
const PAGE_ITEMS_FILE = fileURLToPath(new URL('./preview-page-items.json', import.meta.url))
const ITEMS_HINT = 'run `pnpm design:page-items`, review the diff of e2e/ui-system/preview-page-items.json, and commit it with the change that added or removed the frame or board'
test('preview-page-items.json lists the frames and boards the preview draws', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/preview.html')
  await settle(page)
  const frames = await page.locator('#root > div > section').evaluateAll(nodes => nodes.filter(section => section.querySelector(':scope > h2') && section.querySelector(':scope > div')).map(section => ({ selector: `[data-frame-id="${section.getAttribute('data-frame-id')}"] > div`, id: section.getAttribute('data-frame-id'), title: section.querySelector(':scope > h2')?.textContent?.trim() || `Frame ${section.getAttribute('data-frame-id')}` })))
  await page.goto('/design.html')
  await settle(page)
  const boards = (await page.getByRole('navigation').filter({ has: page.getByText('Design system', { exact: true }) }).locator(':scope > button').allTextContents()).map(text => text.replace(/\s+/g, ' ').trim())
  await page.goto('/preview.html?notice-placement')
  await settle(page)
  const placement = await page.locator('[data-frame-id^="coverage-notice-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-frame-id')))
  const observed = { frames, boards, placement }
  if (process.env.UPDATE_PAGE_ITEMS === '1') {
    // Same escaping as the committed file, so a re-record diffs only what changed.
    const text = JSON.stringify(observed, null, 2).replace(/[\u007f-\uffff]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
    writeFileSync(PAGE_ITEMS_FILE, `${text}\n`)
    return
  }
  const differ = (name: string, drawn: string[], listed: string[]) => {
    const added = drawn.filter(item => !listed.includes(item)), removed = listed.filter(item => !drawn.includes(item))
    if (added.length || removed.length) return `${name}: drawn but not listed [${added.join(', ')}]; listed but not drawn [${removed.join(', ')}]`
    return drawn.join('\n') === listed.join('\n') ? '' : `${name}: the same items in another order`
  }
  const problems = [
    differ('frames', frames.map(frame => String(frame.id)), PAGE_ITEMS.frames.map(frame => frame.id)),
    differ('boards', boards, PAGE_ITEMS.boards),
    differ('placement', placement.map(String), PAGE_ITEMS.placement),
  ].filter(Boolean)
  expect(problems, `preview-page-items.json is out of date; ${ITEMS_HINT}`).toEqual([])
  expect(observed, `preview-page-items.json has a stale selector or title; ${ITEMS_HINT}`).toEqual(PAGE_ITEMS)
})

for (const frameId of PAGE_ITEMS.placement) test(`placement frames are measured without exemptions: ${frameId}`, async ({ page }, testInfo) => {
  await page.goto('/preview.html?notice-placement')
  const frames = page.locator('[data-frame-id^="coverage-notice-"]')
  expect(await frames.count()).toBe(11)
  expect(await frames.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-frame-id')))).toEqual(PAGE_ITEMS.placement)
  const frame = page.locator(`[data-frame-id="${frameId}"]`)
  const id = (await frame.getAttribute('data-frame-id'))!
  const notices = frame.locator('[data-slot="composer-notice"], [data-slot="notice-strip"]')
  await expect(notices).toHaveCount(1)
  const selector = `[data-frame-id="${id}"] > div`
  await settle(page, selector)
  const result = await measure(page, selector, 'preview.html', id, id)
  await testInfo.attach(`${id}-geometry`, { body: JSON.stringify(result.geometry, null, 2), contentType: 'application/json' })
  for (const check of CHECKS) expect.soft(result.findings[check], `${id}: ${check} ${JSON.stringify(result.diagnostics)}`).toEqual([])
})

for (const [name, body] of [
  ['input', '<span data-slot="search"><input placeholder="Filter sessions" style="margin-left:16px; border:0; padding-left:24px"></span><span style="margin-left:200px">this week</span>'],
  ['navigation', '<button style="margin-left:40px; padding:0; border:0"><span data-slot="list-row-title">Overview</span></button><p style="margin-left:16px">Agents</p>'],
  ['section tabs', '<div role="tablist"><button data-slot="tabs-trigger" style="margin-left:40px; padding:0; border:0">Overview</button></div><p style="margin-left:16px">Chat content</p>'],
  ['nested box', '<pre data-slot="approval-code" style="margin:0 0 0 40px; padding:12px; border:1px solid; width:200px"><code>pnpm test</code></pre>'],
] as const) {
  test(`a header compares with its ${name} body column`, async ({ page }) => {
    await page.setContent(`<main id="root"><section data-surface style="width:400px">
      <header style="padding-left:40px"><h2>Surface label</h2></header><div>${body}</div>
    </section></main>`)
    const read = () => measure(page, '#root', 'fixture', name, name)
    expect((await read()).findings['header-off-body']).toEqual([])
    await page.locator('h2').evaluate(element => { (element as HTMLElement).style.marginLeft = '8px' })
    expect((await read()).findings['header-off-body']).toHaveLength(1)
  })
}

test('a bare bar label shares a search lead while an icon tab shares its text', async ({ page }) => {
  await page.setContent(`<main id="root"><section data-surface style="width:400px">
    <header style="padding-left:40px"><h2>Activity</h2></header>
    <div><span data-slot="search" style="display:block; position:relative; margin-left:40px">
      <svg aria-hidden="true" style="position:absolute; left:0; width:14px; height:14px"></svg>
      <input placeholder="Filter sessions" style="border:0; padding-left:20px">
    </span></div>
  </section></main>`)
  const read = () => measure(page, '#root', 'fixture', 'search', 'Search columns')
  expect((await read()).findings['header-off-body']).toEqual([])
  await page.locator('header').evaluate(element => {
    element.setAttribute('data-slot', 'dock-panel-bar')
    element.querySelector('h2')!.setAttribute('data-slot', 'dock-panel-tab')
    element.querySelector('h2')!.insertAdjacentHTML('afterbegin', '<svg style="position:absolute; width:14px; height:14px"></svg>')
      ; (element as HTMLElement).style.paddingLeft = '60px'
  })
  expect((await read()).findings['header-off-body']).toEqual([])
  await page.locator('h2').evaluate(element => { (element as HTMLElement).style.marginLeft = '8px' })
  expect((await read()).findings['header-off-body']).toHaveLength(1)
})

{

  for (const [item0, slot] of (['list-row-lead', 'row-mark', 'row-face', 'row-choice-mark', 'table-cell-lead']).entries()) test(`row-family leads centre on the row, and a first-line regression is caught [item ${[item0].join('-')}]`, async ({ page }) => {

    await page.setContent(`<main id="root"><div ${slot === 'list-row-lead' ? 'data-slot="list-row"' : ''} style="display:flex;align-items:center;gap:12px;height:100px">
      <span data-slot="${slot}" style="display:flex;width:32px;height:32px"><svg width="20" height="20"></svg></span>
      <div style="line-height:20px">A title<br>A second line<br>A wrapping sentence</div>
    </div></main>`)
    expect((await measure(page, '#root', 'fixture', slot, slot)).findings['lead-off-line']).toEqual([])
    await page.locator(`[data-slot="${slot}"]`).evaluate(el => { (el as HTMLElement).style.transform = 'translateY(-12px)' })
    expect((await measure(page, '#root', 'fixture', slot, slot)).findings['lead-off-line']).toHaveLength(1)


  })
}

test('a below-layout list face centres on its heading and a displaced face is caught', async ({ page }) => {
  await page.setContent(`<main id="root"><div data-slot="list-row" data-subtitle-layout="below" style="display:flex;flex-direction:column;width:400px">
    <div data-slot="list-row-heading" style="display:flex;align-items:center;gap:12px;height:60px">
      <span data-slot="list-row-lead" style="display:flex;width:32px;height:32px"><svg width="20" height="20"></svg></span>
      <div style="line-height:20px">Alpha<br>Waiting</div>
    </div>
    <div data-slot="list-row-subtitle" style="height:100px">A longer description below the heading</div>
  </div></main>`)
  const read = () => measure(page, '#root', 'fixture', 'below-list', 'Below list')
  expect((await read()).findings['lead-off-line']).toEqual([])
  await page.locator('[data-slot="list-row-lead"]').evaluate(element => { (element as HTMLElement).style.transform = 'translateY(-12px)' })
  expect((await read()).findings['lead-off-line']).toHaveLength(1)
})

// A bar notice follows rule C: its tile centres on the whole of wrapped copy, not on line one.
test('a wrapped bar notice centres its tile on its copy and a first-line tile is caught', async ({ page }) => {
  await page.setContent(`<main id="root"><div data-slot="notice-strip" style="display:flex;width:320px;padding:4px 8px"><div data-slot="notice-message" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">
    <span data-slot="notice-lead" style="display:flex;align-items:center;height:20px"><svg width="20" height="20"></svg></span>
    <span data-slot="notice-message-line" style="flex:1;line-height:20px">Alpha was found but would not report its version, so choose Alpha again.</span>
  </div></div></main>`)
  const read = () => measure(page, '#root', 'fixture', 'bar-notice', 'Bar notice')
  expect((await read()).findings['lead-off-line']).toEqual([])
  await page.locator('[data-slot="notice-lead"]').evaluate(element => { (element as HTMLElement).style.alignSelf = 'flex-start' })
  expect((await read()).findings['lead-off-line']).toHaveLength(1)
})

// An entry's own name is not a heading over its trailing reading.
test('a selected list entry does not promote its name to a surface header', async ({ page }) => {
  await page.setContent(`<main id="root"><div data-slot="list-row" style="display:flex;gap:24px;width:400px;background:#eee">
    <div data-slot="list-row-content"><div data-slot="list-row-title">Review project checks</div><div data-slot="list-row-subtitle">3 checks</div></div>
    <div style="margin-left:auto">Selected</div>
  </div></main>`)
  expect((await measure(page, '#root', 'fixture', 'list-entry', 'List entry')).findings['header-off-body']).toEqual([])
  await page.locator('[data-slot="list-row-title"]').evaluate(el => { el.setAttribute('data-slot', 'panel-title') })
  expect((await measure(page, '#root', 'fixture', 'panel-title', 'Panel title')).findings['header-off-body']).toHaveLength(1)
})
