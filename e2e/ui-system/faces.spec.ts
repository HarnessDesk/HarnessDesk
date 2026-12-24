import { expect, test, type Page } from '@playwright/test'

/**
 * Every place the app draws someone follows the person's Faces setting.
 *
 * A face is an agent at work or a person, and takes its corner from
 * `--hd-face-radius` (`docs/design.md` § "Shapes say what a mark is"). What
 * kept that true was review, and review kept finding one more face drawn in a
 * fixed corner: the side-by-side tile, a board's assignees, the Agents panel's
 * rows, a notice's face, the Activity panel's rows (#1218, three rounds).
 *
 * Every primitive that draws a face declares it with `data-shape` (`face`, and
 * `round` for an account's ring, `square` for a thing), so this reads the
 * mounted screens instead of guessing from a class. Under each Faces setting
 * it asks three things of what is on screen:
 *
 *   1. Every declared face computes `--hd-face-radius` (or `-lg`), and is
 *      filled solid, except a notice's face, which keeps its tone's wash, and
 *      an explicit bare glyph, which must keep a transparent ground.
 *   2. Every tile that holds an agent's mark is a face, an account's ring, or
 *      a named exception. A tile drawn in a fixed square or round that holds an
 *      agent is the next one a review would have found.
 *   3. Each surface named below is present, as a face. A refactor that drops a
 *      surface's `data-shape` (or the surface) fails here by name instead of
 *      leaving the census one smaller.
 *
 * The Agents panel draws a row only once a session has delegated, so no page
 * can mount it: `packages/ui/src/design/faces.census.test.ts` reads the source
 * of every screen instead and refuses an agent's mark in a tile that is not a
 * face. The two together are the list of every surface that draws someone.
 *
 * A check that finds nothing passes by default, so each mutation below breaks
 * the rule on purpose and must be caught.
 */

const PREVIEW_READY = '[data-frame-id="sidebar-column"] [data-left-column] [data-left-row] [data-slot="sidebar-menu-button"]'

type Surface = {
  /** What draws it, in the words a review would use. */
  readonly what: string
  /** The preview frame it sits in; absent, the whole page. */
  readonly frame?: string
  readonly selector: string
}

/**
 * How a page takes the Faces setting: the app sets `body[data-hd-faces]`, and
 * the catalogue's own Faces dial sets the two tokens inline (see
 * `design/explorer/Explorer.tsx`). Each page is driven the way its own dial is.
 */
type FacesHow = 'attribute' | 'tokens'

const PAGES: readonly { readonly name: string; readonly url: string; readonly ready: string; readonly how: FacesHow; readonly surfaces: readonly Surface[] }[] = [
  {
    name: 'the preview',
    url: '/preview.html',
    ready: PREVIEW_READY,
    how: 'attribute',
    surfaces: [
      { what: 'an Agent on the roster', frame: 'agents-roster', selector: '[data-slot="icon-tile"][data-shape="face"]' },
      { what: 'a notice carrying an agent’s face', frame: 'conversation-composer', selector: ':not([data-slot])[data-tone][data-shape="face"]' },
      { what: 'Trajectory’s Events-filter rows', frame: 'panel-activity', selector: '[data-slot="icon-tile"][data-shape="face"]' },
      { what: 'a channel’s bare sender glyphs', frame: 'room-channel-grouping', selector: '[data-slot="icon-tile"][data-shape="face"][data-variant="bare"]' },
      { what: 'a person’s face in a channel', frame: 'room-channel-grouping', selector: 'span[data-shape="face"]:not([data-slot])' },
      { what: 'the setup survey’s runtime faces', frame: 'setup-survey', selector: '[data-slot="icon-tile"][data-shape="face"]' },
    ],
  },
  {
    name: 'signed-in account',
    url: '/preview.html?desk-account=settings',
    ready: '[data-page-destination="settings"] span[data-shape="face"]',
    how: 'attribute',
    surfaces: [
      { what: 'the signed-in seat', selector: '[data-left-seat] span[data-shape="face"]' },
      { what: 'the account record', selector: '[data-page-destination="settings"] span[data-shape="face"]' },
    ],
  },
  {
    name: 'side by side',
    url: '/preview.html?side-by-side',
    ready: PREVIEW_READY,
    how: 'attribute',
    surfaces: [
      { what: 'a side-by-side tile, two columns', frame: 'side-by-side-two', selector: '[data-slot="icon-tile"][data-shape="face"]' },
      { what: 'a side-by-side tile, four columns', frame: 'side-by-side-four', selector: '[data-slot="icon-tile"][data-shape="face"]' },
    ],
  },
  {
    name: 'the catalogue’s lists',
    url: '/design.html?view=list',
    ready: '[data-slot="avatar-stack"]',
    how: 'tokens',
    surfaces: [{ what: 'an avatar stack’s members', selector: '[data-slot="avatar-stack"] [data-shape="face"]' }],
  },
]

/**
 * Tiles that hold an agent's mark and are deliberately not a face. An account's
 * ring is not one of these: it is `round` and is not an `IconTile`.
 */
type Excused = readonly { readonly frame: string; readonly slot: string; readonly shape: string }[]

const NOT_SOMEONE: Excused = []

const dial = (page: Page, label: string) =>
  page.locator('label').filter({ hasText: new RegExp(`^${label}`) }).locator('select').first()

const open = async (page: Page, url: string, ready: string) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(url)
  await page.waitForSelector(ready)
  if (url === '/preview.html') await page.evaluate(() => {
    const { store, sessionKey } = (window as unknown as { __hdPreview: {
      store: import('../../packages/ui/src/state/store').AppStore & { patch(value: object): void }; sessionKey: string
    } }).__hdPreview
    const main = { root: { kind: 'pane', id: 'preview', view: { kind: 'conversation', session: sessionKey } }, focused: 'preview', expanded: null }
    store.patch({ layout: main, workbench: { ...store.getSnapshot().workbench, main, focus: null } })
  })
  await page.evaluate(async () => { await document.fonts.ready })
}

/** Faces are round unless the person chose square: an absent attribute is round. */
const setFaces = (page: Page, how: FacesHow, faces: 'square' | 'round') =>
  page.evaluate(({ how, value }) => {
    if (how === 'attribute') {
      if (value === 'round') document.body.removeAttribute('data-hd-faces')
      else document.body.setAttribute('data-hd-faces', value)
      return
    }
    const round = value === 'round'
    document.body.style.setProperty('--hd-face-radius', round ? 'var(--hd-radius-full)' : 'var(--hd-radius-sm)')
    document.body.style.setProperty('--hd-face-radius-lg', round ? 'var(--hd-radius-full)' : 'var(--hd-radius)')
  }, { how, value: faces })

type FaceFinding = { rule: string; where: string; slot: string; detail: string }

const faceReport = (page: Page, exceptions: Excused) =>
  page.evaluate((excused) => {
    const probe = (token: string, scope: Element = document.body) => {
      const el = scope.appendChild(document.createElement('div'))
      el.style.cssText = `position:absolute;visibility:hidden;width:24px;height:24px;border-radius:var(${token})`
      const value = getComputedStyle(el).borderTopLeftRadius
      el.remove()
      return value
    }
    const corners = [probe('--hd-face-radius'), probe('--hd-face-radius-lg')]
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      return r.width >= 1 && r.height >= 1 && (el as HTMLElement).checkVisibility?.() !== false
    }
    const where = (el: Element) => el.closest('[data-frame-id]')?.getAttribute('data-frame-id') ?? '(page)'
    const slot = (el: Element) => el.getAttribute('data-slot') ?? el.tagName.toLowerCase()
    const findings: FaceFinding[] = []
    let faces = 0
    for (const el of document.querySelectorAll('[data-shape="face"]')) {
      if (!visible(el)) continue
      faces += 1
      const cs = getComputedStyle(el)
      // Only the face leads that read this token gain the family corner.
      const familyLead = el.parentElement?.matches('[data-slot="list-row-lead"], [data-slot="table-cell-lead"], [data-slot="row-face"]')
      const wanted = familyLead ? [...corners, probe('--hd-table-face-radius', el.parentElement!)] : corners
      if (!wanted.includes(cs.borderTopLeftRadius)) {
        findings.push({ rule: 'corner', where: where(el), slot: slot(el), detail: `${cs.borderTopLeftRadius}, wanted ${wanted.join(' or ')}` })
      }
      // A notice's face keeps its tone's wash (it has no data-slot and a tone):
      // translucent by design, so it is not held to solid. It is held to the
      // wash its tone paints, read from the same tile drawn without the face
      // (so the tone-to-token mapping is not copied here): opaque, washed out
      // or gone are all a different ground, and it must be visible at all.
      const notice = !el.hasAttribute('data-slot') && el.hasAttribute('data-tone')
      if (notice) {
        const twin = el.cloneNode(false) as HTMLElement
        twin.removeAttribute('data-shape')
        el.after(twin)
        const wash = getComputedStyle(twin).backgroundColor
        twin.remove()
        const alpha = cs.backgroundColor.match(/^rgba\(.*,\s*([\d.]+)\)$/)?.[1]
        if (cs.backgroundColor !== wash || (alpha !== undefined && Number(alpha) === 0)) {
          findings.push({ rule: 'ground', where: where(el), slot: slot(el), detail: `${cs.backgroundColor}, its tone paints ${wash}` })
        }
      } else if (el.matches('[data-slot="icon-tile"][data-variant="bare"]')) {
        // Bare is a declared glyph variant, not an exemption from the ground
        // contract. A plate or wash changes that variant just as transparency
        // changes a filled identity tile; both must be caught.
        const alpha = cs.backgroundColor.match(/^rgba\(.*,\s*([\d.]+)\)$/)?.[1]
        if (cs.backgroundColor !== 'transparent' && Number(alpha) !== 0) {
          findings.push({ rule: 'glyph-ground', where: where(el), slot: slot(el), detail: cs.backgroundColor })
        }
      } else if (!/^rgb\(/.test(cs.backgroundColor)) {
        findings.push({ rule: 'solid', where: where(el), slot: slot(el), detail: cs.backgroundColor })
      }
    }
    for (const el of document.querySelectorAll('[data-shape]')) {
      const shape = el.getAttribute('data-shape') ?? ''
      if (!['face', 'round', 'square'].includes(shape) || !visible(el)) continue
      if (!el.querySelector('svg.brand:not(.brand-github):not(.brand-harnessdesk), svg.lucide-bot')) continue
      if (shape === 'face') continue
      // An account's ring holds a mark and is round, and is not a tile.
      if (shape === 'round' && slot(el) !== 'icon-tile') continue
      const named = excused.some((one) => one.frame === where(el) && one.slot === slot(el) && one.shape === shape)
      if (!named) findings.push({ rule: 'mark', where: where(el), slot: slot(el), detail: `an agent's mark in a ${shape} tile` })
    }
    return { corners, faces, findings }
  }, exceptions)

const surfaceCount = (page: Page, surface: Surface) =>
  page.evaluate(({ frame, selector }) => {
    const root: ParentNode = frame ? (document.querySelector(`[data-frame-id="${frame}"]`) ?? document.createElement('div')) : document
    return [...root.querySelectorAll(selector)].filter((el) => {
      const r = el.getBoundingClientRect()
      return r.width >= 1 && r.height >= 1
    }).length
  }, { frame: surface.frame ?? null, selector: surface.selector })

for (const theme of ['light', 'dark'] as const) {
  test(`app icons retain their square crop without scaling artwork under either Faces setting in ${theme}`, async ({ page }) => {
    await open(page, '/preview.html', PREVIEW_READY)
    await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
    await page.getByRole('combobox', { name: 'settings page', exact: true }).selectOption('appearance')
    const profile = page.locator('[data-frame-id="settings-sheet"]')
    await profile.getByRole('button', { name: 'Change…', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'App icon', exact: true })
    let appCorner: string | undefined
    for (const shape of ['round', 'square'] as const) {
      await setFaces(page, 'attribute', shape)
      for (const name of ['Paper', 'Ink', 'Blueprint']) {
        const choice = dialog.getByRole('radio', { name, exact: true })
        await choice.click()
        await expect(choice).toHaveAttribute('aria-checked', 'true')
        const plates = dialog.locator('[data-slot="face-picture-plate"]')
        // Three whales and five brand colourways have native plates.
        await expect(plates).toHaveCount(8)
        await expect(choice.locator('[data-shape="square"]')).toHaveCount(1)
        const corner = await choice.locator('[data-shape="square"]').evaluate(node => getComputedStyle(node).borderRadius)
        if (appCorner !== undefined) expect(corner).toBe(appCorner)
        appCorner = corner
        const pictures = await plates.evaluateAll(elements => elements.map(plate => {
          const face = plate.parentElement!, image = plate.querySelector('img')!
          const a = face.getBoundingClientRect(), b = plate.getBoundingClientRect(), c = image.getBoundingClientRect()
          return {
            overflow: getComputedStyle(plate).overflow,
            corner: getComputedStyle(plate).borderRadius,
            faceCorner: getComputedStyle(face).borderRadius,
            inset: b.width / a.width,
            width: c.width - a.width, height: c.height - a.height,
            centreX: c.x + c.width / 2 - (a.x + a.width / 2),
            centreY: c.y + c.height / 2 - (a.y + a.height / 2),
          }
        }))
        for (const picture of pictures) {
          expect(picture.overflow).toBe('hidden')
          expect(picture.corner).toBe(picture.faceCorner)
          expect(picture.inset).toBeCloseTo(824 / 1024, 2)
          for (const difference of [picture.width, picture.height, picture.centreX, picture.centreY]) {
            expect(Math.abs(difference)).toBeLessThan(0.1)
          }
        }
      }
      for (const name of ['Plain', 'Wizard']) {
        const choice = dialog.getByRole('radio', { name, exact: true })
        await expect(choice.locator('[data-slot="face-picture-plate"]')).toHaveCount(0)
        expect(await choice.locator('img').evaluate(image => image.parentElement?.getAttribute('data-shape'))).toBe('square')
      }
    }
  })
}

test.describe('rule: faces', () => {
  for (const spec of PAGES) {
    test(`rule: faces — ${spec.name}: every face follows the Faces setting, and every named surface is a face`, async ({ page }) => {
      await open(page, spec.url, spec.ready)
      const seen: Record<string, string> = {}
      for (const faces of ['square', 'round'] as const) {
        await setFaces(page, spec.how, faces)
        const report = await faceReport(page, NOT_SOMEONE)
        seen[faces] = report.corners[0] ?? ''
        expect(report.faces, `${spec.name}/${faces}: no face was found`).toBeGreaterThan(0)
        expect(report.findings, `${spec.name}/${faces}`).toEqual([])
        for (const surface of spec.surfaces) {
          expect(await surfaceCount(page, surface), `${spec.name}/${faces}: ${surface.what} is not a face (or is not drawn)`).toBeGreaterThan(0)
        }
      }
      // The setting has to move the corner, or the rule above proves nothing.
      expect(seen['round'], `${spec.name}: the Faces setting did not change --hd-face-radius`).not.toBe(seen['square'])
    })
  }

  // Before a name in a list of Team work the mark says which agent, once, and is not a face: nothing stands behind it.
  test('rule: faces — a Team’s seats and a board card’s holder draw the mark bare', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    for (const place of ['[data-frame-id="goal-roster"] [data-slot="list-row-lead"]', '[data-frame-id="board-populated"] [data-slot="board-card"]']) {
      const marks = page.locator(`${place} svg.brand:not(.brand-github), ${place} svg.lucide-bot`)
      await expect(marks.first(), place).toBeVisible()
      for (const mark of await marks.all()) {
        expect(await mark.evaluate(el => ({ width: el.getBoundingClientRect().width, tile: el.closest('[data-shape]') !== null })), place).toEqual({ width: 16, tile: false })
      }
    }
  })

  test('rule: faces — the preview, in dark', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    await dial(page, 'theme').selectOption('dark')
    for (const faces of ['square', 'round'] as const) {
      await setFaces(page, spec.how, faces)
      expect((await faceReport(page, NOT_SOMEONE)).findings, `dark/${faces}`).toEqual([])
    }
  })

  test('rule: faces — the checker catches a face drawn in a fixed corner under round faces', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    await setFaces(page, spec.how, 'round')
    expect((await faceReport(page, NOT_SOMEONE)).findings).toEqual([])
    await page.addStyleTag({ content: '[data-frame-id="agents-roster"] [data-slot="icon-tile"][data-shape="face"] { border-radius: 2px !important; }' })
    const after = await faceReport(page, NOT_SOMEONE)
    expect(after.findings.some((f) => f.rule === 'corner' && f.where === 'agents-roster')).toBe(true)
  })

  test('rule: faces — the checker catches a face that is not solid', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    await page.addStyleTag({ content: '[data-frame-id="agents-roster"] [data-slot="icon-tile"][data-shape="face"] { background-color: rgba(0, 0, 0, 0.1) !important; }' })
    const after = await faceReport(page, NOT_SOMEONE)
    expect(after.findings.some((f) => f.rule === 'solid' && f.where === 'agents-roster')).toBe(true)
  })

  test('rule: faces — the checker catches a bare sender glyph painted with a plate or wash', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    const glyph = '[data-frame-id="room-channel-grouping"] [data-slot="icon-tile"][data-shape="face"][data-variant="bare"]'
    await expect(page.locator(glyph).first()).toBeVisible()
    expect((await faceReport(page, NOT_SOMEONE)).findings).toEqual([])
    for (const ground of ['rgb(52, 88, 240)', 'rgba(52, 88, 240, 0.1)']) {
      const style = await page.addStyleTag({ content: `${glyph} { background-color: ${ground} !important; }` })
      const after = await faceReport(page, NOT_SOMEONE)
      expect(after.findings.some(f => f.rule === 'glyph-ground' && f.where === 'room-channel-grouping'), ground).toBe(true)
      await style.evaluate(el => el.remove())
    }
    expect((await faceReport(page, NOT_SOMEONE)).findings).toEqual([])
  })

  test('rule: faces — the checker catches a notice’s face that lost its ground', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    // A notice's face is translucent by design (its tone's wash), so it is not held to solid; it is held to having a ground at all.
    expect((await faceReport(page, NOT_SOMEONE)).findings).toEqual([])
    await page.addStyleTag({ content: '[data-frame-id="conversation-composer"] :not([data-slot])[data-tone][data-shape="face"] { background-color: transparent !important; }' })
    const after = await faceReport(page, NOT_SOMEONE)
    expect(after.findings.some((f) => f.rule === 'ground' && f.where === 'conversation-composer')).toBe(true)
  })

  test('rule: faces — the checker catches a notice’s face painted solid or washed out', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    expect((await faceReport(page, NOT_SOMEONE)).findings).toEqual([])
    // The wash is the tone's own, so any other ground on the face is wrong: too heavy (opaque) or too faint to see.
    for (const ground of ['rgb(52, 88, 240)', 'rgba(52, 88, 240, 0.01)']) {
      const style = await page.addStyleTag({ content: `[data-frame-id="conversation-composer"] :not([data-slot])[data-tone][data-shape="face"] { background-color: ${ground} !important; }` })
      const after = await faceReport(page, NOT_SOMEONE)
      expect(after.findings.some((f) => f.rule === 'ground' && f.where === 'conversation-composer'), ground).toBe(true)
      await style.evaluate((el) => el.remove())
    }
    expect((await faceReport(page, NOT_SOMEONE)).findings).toEqual([])
  })

  test('rule: faces — the checker catches an agent’s mark in a tile that is not a face, with no setup exception', async ({ page }) => {
    const spec = PAGES[0]!
    await open(page, spec.url, spec.ready)
    const before = await faceReport(page, NOT_SOMEONE)
    expect(before.findings.filter((f) => f.rule === 'mark')).toEqual([])
    // Someone drew an agent in a square: the next one a review would have found.
    await page.evaluate(() => {
      const tile = document.querySelector('[data-frame-id="agents-roster"] [data-slot="icon-tile"][data-shape="face"]:has(svg.brand, svg.lucide-bot)')
      tile?.setAttribute('data-shape', 'square')
    })
    const after = await faceReport(page, NOT_SOMEONE)
    expect(after.findings.some((f) => f.rule === 'mark' && f.where === 'agents-roster')).toBe(true)
    // Setup now follows the same rule; putting its old square back is caught.
    await page.evaluate(() => {
      document.querySelector('[data-frame-id="setup-survey"] [data-slot="icon-tile"]')?.setAttribute('data-shape', 'square')
    })
    const bare = await faceReport(page, [])
    expect(bare.findings.some((f) => f.rule === 'mark' && f.where === 'setup-survey')).toBe(true)
  })
})


test('rule: faces — table corners are scoped to the family lead', async ({ page }) => {
  await page.setContent(`<main id="root"><style>
    body { --hd-face-radius:6px; --hd-face-radius-lg:10px; --hd-table-face-radius:8px; }
    [data-shape=face] { display:block;width:32px;height:32px;border-radius:8px;background:rgb(240,240,240); }
  </style><div data-slot="list-row-lead"><span data-shape="face"></span></div></main>`)
  expect((await faceReport(page, [])).findings).toEqual([])
  await page.locator('[data-slot="list-row-lead"]').evaluate(el => el.removeAttribute('data-slot'))
  expect((await faceReport(page, [])).findings.filter(f => f.rule === 'corner')).toHaveLength(1)
})

test('rule: faces — bare glyphs and filled identities keep independent ground contracts', async ({ page }) => {
  await page.setContent(`<style>
    body { --hd-face-radius:6px; --hd-face-radius-lg:10px; }
    [data-shape=face] { display:block;width:32px;height:32px;border-radius:6px; }
    [data-variant=default] { background:rgb(240,240,240); }
  </style><span id="filled" data-slot="icon-tile" data-shape="face" data-variant="default"></span>
  <span id="glyph" data-slot="icon-tile" data-shape="face" data-variant="bare"></span>`)
  expect((await faceReport(page, [])).findings).toEqual([])
  await page.locator('#filled').evaluate(el => { (el as HTMLElement).style.backgroundColor = 'transparent' })
  expect((await faceReport(page, [])).findings.map(f => f.rule)).toEqual(['solid'])
  await page.locator('#glyph').evaluate(el => { (el as HTMLElement).style.backgroundColor = 'rgb(240,240,240)' })
  expect((await faceReport(page, [])).findings.map(f => f.rule)).toEqual(['solid', 'glyph-ground'])
})


for (const theme of ['light','dark'] as const) {
 test(`Board assignee rings follow the card surface in ${theme}`,async({page})=>{
  await page.emulateMedia({colorScheme:theme})
  await page.goto('/design.html?view=kanban')
  const faces=page.locator('[data-slot="board-card"] [data-slot="avatar"]')
  await expect(faces.first()).toBeVisible()
  for(const palette of ['harnessdesk','editorial']) {
   await page.evaluate(palette=>document.body.setAttribute('data-hd-palette',palette),palette)
   for(const face of await faces.all()) {
    expect(await face.evaluate(el=>{
     const card=el.closest('[data-slot="board-card"]')!
     const probe=document.createElement('span');probe.style.backgroundColor='var(--stack-surface,var(--hd-background))';el.append(probe)
     const ring=getComputedStyle(probe).backgroundColor;probe.remove()
     return {matched:ring===getComputedStyle(card).backgroundColor,painted:getComputedStyle(el).boxShadow.includes(ring)}
    })).toEqual({matched:true,painted:true})
   }
  }
 })
}

for (const theme of ['light', 'dark'] as const) {
  test(`Agent roster faces follow Faces while provider marks retain their own geometry in ${theme}`, async ({ page }) => {
    await open(page, '/preview.html', PREVIEW_READY)
    await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
    await page.getByRole('combobox', { name: 'settings page', exact: true }).selectOption('runtimes')
    await page.locator('[data-frame-id="settings-sheet"] [data-slot="agent-row"]').first().click()
    await page.getByRole('combobox', { name: 'agents focus', exact: true }).selectOption('overview')
    const corners: Record<string, string[]> = { square: [], round: [] }
    let providerDrawing: string | null = null
    for (const faces of ['square', 'round'] as const) {
      await page.getByRole('combobox', { name: 'faces', exact: true }).selectOption(faces)
      await expect(page.locator('[data-frame-id="settings-sheet"] [data-topbar-mark]')).toHaveCount(0)
      // The account row's face, not the agent's own tile that heads the page.
      const provider = page.locator('[data-frame-id="settings-sheet"] [data-page-destination="settings"]:visible [data-kind="record"] [data-slot="row-face"] svg').first()
      await expect(provider).toHaveCount(1)
      await expect(provider).toHaveCSS('border-radius', '0px')
      const glyph = (await provider.boundingBox())!
      expect(glyph.width).toBe(14)
      expect(glyph.height).toBe(14)
      const drawing = await provider.innerHTML()
      if (providerDrawing === null) providerDrawing = drawing
      else expect(drawing).toBe(providerDrawing)
      await expect(page.locator('[data-frame-id="agents-roster"] [data-topbar-mark]')).toHaveCount(0)
      const mark = page.locator('[data-frame-id="agents-roster"] [data-slot="agent-card"][aria-label="Code reviewer"] [data-shape="face"]')
      await expect(mark).toHaveCount(1)
      corners[faces]!.push(await mark.evaluate(el => getComputedStyle(el).borderTopLeftRadius))
      expect((await faceReport(page, [])).findings).toEqual([])
    }
    for (const [index, corner] of corners.square!.entries()) expect(corners.round![index]).not.toBe(corner)
  })

  test(`identity badges stay outside the crop and use their row surface in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/preview.html?icon-followups')
    const face = page.locator('[data-frame-id="icon-settings"] [data-slot="icon-tile"][data-shape="face"]').first()
    await expect(face.locator('[data-slot="face-badge"]')).toBeVisible()
    expect(await face.evaluate(el => {
      const badge = el.querySelector('[data-slot="face-badge"]')!
      const rows = el.closest('[data-slot="rows"]')!
      const probe = document.createElement('span')
      probe.style.backgroundColor = 'var(--stack-surface,var(--hd-background))'
      el.append(probe)
      const surface = getComputedStyle(probe).backgroundColor
      probe.remove()
      const a = el.getBoundingClientRect(), b = badge.getBoundingClientRect()
      return {
        visible: getComputedStyle(el).overflow === 'visible',
        outside: b.right > a.right && b.bottom > a.bottom,
        matching: surface === getComputedStyle(rows).backgroundColor,
        cutout: getComputedStyle(badge).boxShadow.includes(surface),
      }
    })).toEqual({ visible: true, outside: true, matching: true, cutout: true })
  })
}
